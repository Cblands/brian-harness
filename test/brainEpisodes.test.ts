import { describe, expect, it } from 'vitest';
import type { Agent, AgentRun } from '@shared/agents';
import type { CheapModel } from '../src/main/brain/cheap';
import { EPISODE_SYSTEM, Episodes } from '../src/main/brain/episodes';
import { episodeOfAgentRun, episodeOfInvestigation, episodeOfThreadCheck } from '../src/main/brain/episodeSources';
import { testDb } from './helpers/db';

function setup(answers: string[]) {
  const { db, repos, tracker } = testDb();
  const calls: { system: string; prompt: string }[] = [];
  const cheap: Pick<CheapModel, 'complete' | 'available'> = {
    available: () => true,
    complete: async (i) => {
      calls.push(i);
      return { text: answers.shift() ?? 'nothing new', accountId: 'a', modelId: 'm', costUsd: 0 };
    },
  };
  return { db, repos, calls, episodes: new Episodes({ repos, cheap, tracker }) };
}

const ep = { scope: 'repo:acme/web', sourceRef: 'https://github.com/acme/web/pull/3', title: 'Pipeline on acme/web#3', material: 'Outcome: done; 1 fix cycle' };

describe('episodic notes', () => {
  it('writes 1-3 lines as an episodic note with scope and source, knowing what is already noted', async () => {
    const { repos, calls, episodes, db } = setup([
      '- The web repo’s tests need `npm ci` first.\n- Locale bugs keep coming back in the cache layer.\n- Third.\n- Fourth is dropped.',
      'nothing new.',
    ]);
    episodes.capture(ep);
    await episodes.flush();
    const [n] = repos.brainNotes.listByScope('episodic', 'repo:acme/web');
    expect(n).toMatchObject({ kind: 'episodic', title: 'Learned: Pipeline on acme/web#3', sourceRef: ep.sourceRef, scope: 'repo:acme/web' });
    expect(n!.body.split('\n')).toEqual(['The web repo’s tests need `npm ci` first.', 'Locale bugs keep coming back in the cache layer.', 'Third.']);
    expect(calls[0]!.system).toBe(EPISODE_SYSTEM);
    expect(calls[0]!.prompt).toContain('(nothing yet)');
    // The next one sees it, and "nothing new" writes nothing.
    episodes.capture({ ...ep, title: 'Pipeline on acme/web#4' });
    await episodes.flush();
    expect(calls[1]!.prompt).toContain('- The web repo’s tests need `npm ci` first.');
    expect(repos.brainNotes.listByScope('episodic', 'repo:acme/web')).toHaveLength(1);
    const ev = db.prepare("SELECT meta_json FROM app_events WHERE kind = 'episodic_written' ORDER BY created_at").all() as { meta_json: string }[];
    expect(ev.map((e) => JSON.parse(e.meta_json).skipped)).toEqual([false, true]);
  });

  it('does nothing when switched off', async () => {
    const { repos, calls, episodes } = setup(['A fact.']);
    repos.settings.set('brain_episodic', '0');
    episodes.capture(ep);
    await episodes.flush();
    expect(calls).toHaveLength(0);
  });

  it('builds episodes from investigations, follow-up checks and agent runs (not from brain agents or other actions)', () => {
    const { repos } = setup([]);
    const note = repos.brainNotes.create({
      kind: 'investigation',
      title: 'r',
      body: '## Likely cause\nThe batch job fills /tmp.\n## Suggested first action\nx',
      sourceRef: null,
    });
    const inv = {
      id: 'i',
      status: 'done',
      runbookId: 'rb1',
      noteId: note.id,
      verdict: 'known',
      confidence: 'high',
      cause: 'tmp full',
      firstAction: 'clean tmp',
    } as never;
    const alert = { id: 'a', message: 'Disk 91%', priority: 'P3', source: 'datadog' } as never;
    expect(episodeOfInvestigation(repos, inv, alert)).toMatchObject({ scope: 'alert:rb1', material: expect.stringContaining('The batch job fills /tmp.') });
    expect(episodeOfInvestigation(repos, { ...(inv as object), runbookId: null } as never, alert)).toBeNull();
    const pr = { repo: 'acme/web', number: 3, url: 'u', title: 'T', authorLogin: 'sam' } as never;
    expect(episodeOfThreadCheck(pr, [{ thread: 'T1', path: 'a.ts', verdict: 'pushback', note: 'author disagrees', reply: 'r' }]).material).toContain(
      '- a.ts: pushback — author disagrees',
    );
    const agent = { id: 'g', name: 'Digest', action: 'turn', seedKey: null } as Agent;
    const run = { id: 'r', status: 'done', summary: 'ok', errorText: null, messageId: 'm' } as AgentRun;
    expect(episodeOfAgentRun(run, agent, 'reply')).toMatchObject({ scope: 'agent:g', sourceRef: 'message:m' });
    expect(episodeOfAgentRun(run, { ...agent, seedKey: 'brain-consolidation' }, null)).toBeNull();
    expect(episodeOfAgentRun(run, { ...agent, action: 'investigate' }, null)).toBeNull();
  });
});

describe('voice exemplars', () => {
  it('keeps only edited pieces, prefers the same repo, and gives at most three to a draft', async () => {
    const { Exemplars } = await import('../src/main/brain/exemplars');
    const { repos } = setup([]);
    const ex = new Exemplars({ repos, cheap: { available: () => false, complete: async () => Promise.reject(new Error('x')) } });
    expect(
      ex.capture({ repo: 'o/r', kind: 'reply', title: 'o/r#1', sourceRef: null, edits: [{ where: 'a.ts:1', draft: 'Same text', posted: 'Same   text' }] }),
    ).toBeNull();
    const ids: string[] = [];
    for (let i = 0; i < 4; i++)
      ids.push(
        ex.capture({
          repo: 'o/r',
          kind: 'reply',
          title: `o/r#${i}`,
          sourceRef: null,
          edits: [{ where: 'a.ts:1', draft: `Long draft ${i}`, posted: `Short ${i}` }],
        })!,
      );
    ex.capture({ repo: 'other/x', kind: 'review', title: 'other/x#9', sourceRef: null, edits: [{ where: 'overall comment', draft: 'A', posted: 'B' }] });
    const v = (await ex.forPrompt('o/r', 'anything'))!;
    expect(v.sources).toHaveLength(3);
    expect(v.sources.every((s) => s.kind === 'exemplar' && s.title.startsWith('Voice: reply on o/r#'))).toBe(true);
    expect(v.block).toContain('## How I edit your drafts (examples)');
    expect(v.block).not.toContain('(pending)');
    repos.settings.set('brain_exemplars', '0');
    expect(ex.capture({ repo: 'o/r', kind: 'reply', title: 't', sourceRef: null, edits: [{ where: 'w', draft: 'a', posted: 'b' }] })).toBeNull();
  });
});
