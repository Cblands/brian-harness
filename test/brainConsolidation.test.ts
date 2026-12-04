import { describe, expect, it } from 'vitest';
import { CONSOLIDATION_SEED, seedBrainAgents } from '../src/main/brain/agents';
import type { CheapModel } from '../src/main/brain/cheap';
import { Consolidator } from '../src/main/brain/consolidation';
import { AgentRunner } from '../src/main/agents/runner';
import { AgentRunsSource } from '../src/main/inbox/inbox';
import { Jobs } from '../src/main/jobs/jobs';
import { testDb } from './helpers/db';

type Planner = (prompt: string, ids: string[]) => object;

function setup(planner: Planner, costPerCall = 0.01) {
  const { db, repos, tracker } = testDb();
  const prompts: string[] = [];
  const cheap: Pick<CheapModel, 'complete' | 'available'> = {
    available: () => true,
    complete: async ({ prompt }) => {
      prompts.push(prompt);
      const ids = [...prompt.matchAll(/^- \[(\w+)\]/gm)].map((m) => m[1]!);
      return {
        text: `Done.\n\n\`\`\`brian-consolidation\n${JSON.stringify(planner(prompt, ids))}\n\`\`\``,
        accountId: 'a',
        modelId: 'm',
        costUsd: costPerCall,
      };
    },
  };
  const consolidator = new Consolidator({ db, repos, cheap, tracker });
  const ep = (scope: string, body: string) =>
    repos.brainNotes.create({ kind: 'episodic', title: `Learned: ${body.slice(0, 20)}`, body, sourceRef: null, scope });
  return { db, repos, tracker, consolidator, prompts, ep };
}

describe('nightly consolidation', () => {
  it('merges duplicates, deletes superseded notes, and turns a fact seen three times into a profile suggestion', async () => {
    const byBody = new Map<string, string>();
    const w = setup((_p, ids) => {
      const id = (b: string) => ids.find((x) => byBody.get(x) === b)!;
      return {
        merge: [{ ids: [id('Deploys need a feature flag.'), id('Every deploy goes behind a feature flag.')], text: 'Deploys go behind a feature flag.' }],
        delete: [
          { id: id('CI runs on Node 20.'), why: `superseded by ${id('CI moved to Node 24.')}` },
          { id: 'NOT-AN-ID', why: 'x' },
        ],
        facts: [
          {
            text: 'I own the payments service.',
            section: 'Services I own',
            ids: [id('Payments alerts page me.'), id('I fixed the payments retry bug.'), id('Payments deploys are mine.')],
          },
          { text: 'Only two notes back this.', section: 'Who I am', ids: [id('CI moved to Node 24.'), id('Payments alerts page me.')] },
        ],
      };
    });
    for (const b of [
      'Deploys need a feature flag.',
      'Every deploy goes behind a feature flag.',
      'CI runs on Node 20.',
      'CI moved to Node 24.',
      'Payments alerts page me.',
      'I fixed the payments retry bug.',
      'Payments deploys are mine.',
    ]) {
      byBody.set(w.ep('repo:acme/pay', b).id, b);
    }
    w.ep('repo:lonely/one', 'Only one note here.');
    const r = await w.consolidator.run({ runId: 'run1' });
    expect(w.prompts).toHaveLength(1); // the lonely scope has one note: nothing to consolidate
    expect(r).toMatchObject({ scopes: 1, merged: 1, deleted: 1, suggestions: 1, stoppedByBudget: false, errors: [] });
    const left = w.repos.brainNotes.listByScope('episodic', 'repo:acme/pay').map((n) => n.body);
    expect(left).toContain('Deploys go behind a feature flag.');
    expect(left).not.toContain('CI runs on Node 20.');
    expect(left).toHaveLength(5);
    const [s] = w.consolidator.suggestions();
    expect(s).toMatchObject({ section: 'Services I own', text: 'I own the payments service.', status: 'pending' });
    expect(s!.evidence).toHaveLength(3);
    const report = w.repos.brainNotes.get(r.reportNoteId)!;
    expect(report).toMatchObject({ kind: 'note', title: expect.stringMatching(/^Brain consolidation \d{4}-\d{2}-\d{2}$/), sourceRef: 'consolidation:run1' });
    expect(report.body).toContain('repo:acme/pay: 7 notes → merged 1, deleted 1, 1 profile suggestion(s)');
    expect((w.db.prepare("SELECT meta_json FROM app_events WHERE kind = 'consolidation_run'").get() as { meta_json: string }).meta_json).toContain(
      '"merged":1',
    );

    // Applying edits the profile (never automatic); the same fact isn't suggested again.
    w.consolidator.apply(s!.id);
    expect(w.repos.brainProfile.markdown()).toMatch(/## Services I own\n[\s\S]*- I own the payments service\./);
    expect(w.consolidator.suggestions()).toHaveLength(0);
    expect(w.consolidator.suggestions('applied')).toHaveLength(1);
    await w.consolidator.run();
    expect(w.consolidator.suggestions()).toHaveLength(0);
  });

  it('applies an edited suggestion to a new section, refuses one over the cap, and dismisses', async () => {
    const w = setup((_p, ids) => ({ facts: [{ text: 'I am on the platform team.', section: 'Rotations', ids: ids.slice(0, 3) }] }));
    for (let i = 0; i < 3; i++) w.ep('agent:x', `Platform note ${i}`);
    await w.consolidator.run();
    const [s] = w.consolidator.suggestions();
    w.consolidator.apply(s!.id, { text: 'Platform team, on call every 6th week.' });
    expect(w.repos.brainProfile.markdown()).toContain('## Rotations\n- Platform team, on call every 6th week.');

    const w2 = setup((_p, ids) => ({ facts: [{ text: 'A fact.', section: 'Who I am', ids: ids.slice(0, 3) }] }));
    for (let i = 0; i < 3; i++) w2.ep('agent:y', `n ${i}`);
    await w2.consolidator.run();
    w2.repos.brainProfile.set(`## Who I am\n${'word '.repeat(1650)}`);
    const [s2] = w2.consolidator.suggestions();
    expect(() => w2.consolidator.apply(s2!.id)).toThrow(/limit 2000/);
    w2.consolidator.dismiss(s2!.id);
    expect(w2.consolidator.suggestions()).toHaveLength(0);
  });

  it('stops at the budget', async () => {
    const w = setup(() => ({}), 0.2);
    for (const scope of ['repo:a/a', 'repo:b/b', 'repo:c/c']) for (let i = 0; i < 2; i++) w.ep(scope, `${scope} ${i}`);
    w.repos.settings.set('brain_consolidation_budget_usd', '0.3');
    const r = await w.consolidator.run();
    expect(r).toMatchObject({ scopes: 2, stoppedByBudget: true });
    expect(w.repos.brainNotes.get(r.reportNoteId)!.body).toContain('(stopped: budget reached)');
  });

  it('is a built-in agent: seeded once, enabled at 03:30, and a run with suggestions points the Inbox at Brain › Suggestions', async () => {
    const w = setup((_p, ids) => ({ facts: [{ text: 'Fact.', section: 'Who I am', ids: ids.slice(0, 3) }] }));
    seedBrainAgents(w.repos);
    const agent = w.repos.agents.bySeedKey(CONSOLIDATION_SEED)!;
    expect(agent).toMatchObject({ name: 'Nightly consolidation', enabled: true, action: 'consolidate', trigger: { kind: 'cron', expr: '30 3 * * *' } });
    w.repos.agents.delete(agent.id);
    seedBrainAgents(w.repos);
    expect(w.repos.agents.bySeedKey(CONSOLIDATION_SEED)).toBeNull();

    w.repos.settings.set(`agents_seeded_${CONSOLIDATION_SEED}`, '0');
    seedBrainAgents(w.repos);
    const again = w.repos.agents.bySeedKey(CONSOLIDATION_SEED)!;
    for (let i = 0; i < 3; i++) w.ep('agent:z', `z ${i}`);
    const runner = new AgentRunner({
      repos: w.repos,
      orchestrator: { send: () => Promise.reject(new Error('no turns')) as never, abort: () => {} },
      jobs: new Jobs(w.repos, () => {}),
      tracker: w.tracker,
      consolidate: async (o) => {
        const r = await w.consolidator.run(o);
        return { summary: `Merged ${r.merged}`, needsAttention: r.suggestions > 0 };
      },
      onChanged: () => {},
    });
    const run = await runner.run(again.id, { kind: 'manual' })!.done;
    expect(run).toMatchObject({ status: 'done', needsAttention: true, summary: 'Merged 0' });
    const [item] = new AgentRunsSource(w.repos).list();
    expect(item).toMatchObject({ target: { view: 'brain', tab: 'suggestions' }, actions: ['open'] });
  });
});
