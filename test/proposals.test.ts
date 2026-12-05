import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { Proposals } from '../src/main/autonomy/proposals';
import { Inbox, NotificationsSource, ProposalsSource } from '../src/main/inbox/inbox';
import { Jobs } from '../src/main/jobs/jobs';
import { eventCount, testDb } from './helpers/db';
import { CANCELLED } from '@shared/confirm';
import { recordingConfirm } from './helpers/confirm';

function setup() {
  const { db, repos, tracker } = testDb();
  const ran: string[] = [];
  const notes: { title: string; tier?: string; sourceKind: string }[] = [];
  const dialog = recordingConfirm();
  const proposals = new Proposals({
    confirm: dialog.confirm,
    repos,
    jobs: new Jobs(repos, () => {}),
    tracker,
    notifier: { notify: (n) => (notes.push({ title: n.title, tier: n.tier, sourceKind: n.sourceKind }), true) },
    onChanged: () => {},
  });
  proposals.register({
    taskKind: 'github.merge',
    integration: 'github',
    schema: z.object({ prId: z.string() }),
    target: (a) => ({ view: 'prs', prId: a.prId }),
    run: async (a, ctx) => {
      if (a.prId === 'boom') throw new Error('GitHub said no');
      ran.push(`${a.prId}:${ctx.actor}`);
      repos.audit.record({ actor: ctx.actor, taskKind: 'github.merge', integration: 'github', action: a, result: 'ok', proposalId: ctx.proposalId });
      return { merged: a.prId };
    },
  });
  const source = new ProposalsSource(repos, proposals);
  const inbox = new Inbox([source], () => {});
  const count = (k: string) => eventCount(db, k);
  return { db, repos, proposals, inbox, ran, notes, count, dialog };
}

const agentMerge = (prId: string, trusted: boolean) => ({
  taskKind: 'github.merge',
  action: { prId },
  title: `Merge ${prId}`,
  preview: `Merge **${prId}**`,
  source: { kind: 'agent', id: `run-${prId}` },
  agent: { id: 'a1', trusted },
});

describe('proposals', () => {
  it('an agent at propose yields a proposal, not an action; it shows in the inbox with Approve/Reject', async () => {
    const { repos, proposals, inbox, ran, count } = setup();
    repos.autonomy.set('github.merge', 'propose');
    const r = await proposals.propose(agentMerge('o/r#1', true));
    expect(r).toMatchObject({ executed: false, decision: 'propose_only' });
    expect(r.proposal).toMatchObject({ status: 'proposed', actor: 'agent', agentId: 'a1' });
    expect(ran).toEqual([]);
    expect(inbox.count()).toBe(1);
    const [item] = inbox.list();
    expect(item).toMatchObject({ id: `proposal:${r.proposal.id}`, tier: 'attention', resolveLabel: 'Reject', target: { view: 'prs', prId: 'o/r#1' } });
    expect(item!.actions).toEqual(['approve', 'open']);
    expect(item!.proposal).toMatchObject({ taskKind: 'github.merge', level: 'propose', preview: 'Merge **o/r#1**' });
    inbox.resolve(item!.id); // Reject
    expect(repos.proposals.get(r.proposal.id)!.status).toBe('rejected');
    expect(inbox.count()).toBe(0);
    expect([count('proposal_created'), count('proposal_approved'), count('proposal_rejected')]).toEqual([1, 0, 1]);
  });

  it('observe refuses outright; act_with_approval waits for an untrusted agent and runs for a trusted one (with a report)', async () => {
    const { repos, proposals, ran, notes, db } = setup();
    await expect(proposals.propose(agentMerge('o/r#1', true))).rejects.toThrow(/Observe/);
    expect(repos.proposals.list()).toEqual([]);
    repos.autonomy.set('github.merge', 'act_with_approval');
    const waiting = await proposals.propose(agentMerge('o/r#2', false));
    expect(waiting.decision).toBe('await_approval');
    const trusted = await proposals.propose(agentMerge('o/r#3', true));
    expect(trusted).toMatchObject({ executed: true, result: { merged: 'o/r#3' } });
    expect(notes).toEqual([{ title: 'Done: Merge o/r#3', tier: 'attention', sourceKind: 'proposal_report' }]);
    const approved = await proposals.approve(waiting.proposal.id);
    expect(approved.proposal.status).toBe('executed');
    expect(ran).toEqual(['o/r#3:agent', 'o/r#2:agent']);
    const audit = db.prepare('SELECT proposal_id FROM audit_log ORDER BY rowid').all() as { proposal_id: string }[];
    expect(audit.map((a) => a.proposal_id)).toEqual([trusted.proposal.id, waiting.proposal.id]);
    await expect(proposals.approve(waiting.proposal.id)).rejects.toThrow(/already executed/);
  });

  it('a button click is not an approval: at Act with approval the main process asks, and a no writes nothing', async () => {
    const { repos, proposals, ran, dialog } = setup();
    const clicked = {
      taskKind: 'github.merge',
      action: { prId: 'o/r#5' },
      title: 'Merge o/r#5',
      preview: 'Merge **o/r#5** (squash)',
      source: { kind: 'pr', id: 'o/r#5' },
      confirmed: true,
    };
    repos.autonomy.set('github.merge', 'act_with_approval');
    dialog.answer.yes = false;
    await expect(proposals.propose(clicked)).rejects.toThrow(CANCELLED);
    expect(dialog.asked).toEqual([{ message: 'Merge o/r#5', detail: 'Merge **o/r#5** (squash)', action: 'Approve' }]);
    expect(ran).toEqual([]);
    expect(repos.proposals.list({})).toEqual([]);

    dialog.answer.yes = true;
    expect(await proposals.propose(clicked)).toMatchObject({ executed: true, proposal: { status: 'executed', actor: 'user' } });
    expect(ran).toEqual(['o/r#5:user']);
    expect(dialog.asked).toHaveLength(2);

    // Where nothing would run on the click, nothing is asked: Propose drafts, Act and report is the user's standing yes.
    repos.autonomy.set('github.merge', 'propose');
    expect(await proposals.propose({ ...clicked, source: { kind: 'pr', id: 'o/r#6' } })).toMatchObject({ executed: false });
    repos.autonomy.set('github.merge', 'act_and_report');
    expect(await proposals.propose({ ...clicked, action: { prId: 'o/r#7' }, source: { kind: 'pr', id: 'o/r#7' } })).toMatchObject({ executed: true });
    expect(dialog.asked).toHaveLength(2);
  });

  it('approving a waiting proposal asks too, and says when it raises the level', async () => {
    const { repos, proposals, ran, dialog } = setup();
    repos.autonomy.set('github.merge', 'act_with_approval');
    const waiting = (await proposals.propose(agentMerge('o/r#8', false))).proposal;
    expect(dialog.asked).toEqual([]);
    dialog.answer.yes = false;
    await expect(proposals.approve(waiting.id)).rejects.toThrow(CANCELLED);
    expect(dialog.asked).toEqual([{ message: 'Merge o/r#8', detail: 'Merge **o/r#8**', action: 'Approve' }]);
    expect(repos.proposals.get(waiting.id)!.status).toBe('proposed');
    expect(ran).toEqual([]);

    // Below Act with approval the same dialog is where the raise is agreed to; a no raises nothing.
    repos.autonomy.set('github.merge', 'propose');
    await expect(proposals.approve(waiting.id, { raise: true })).rejects.toThrow(CANCELLED);
    expect(dialog.asked[1]).toMatchObject({
      action: 'Raise and approve',
      detail: expect.stringMatching(/^github\.merge is set to Propose, .* raises it to Act with approval/),
    });
    expect(repos.autonomy.level('github.merge')).toBe('propose');
    dialog.answer.yes = true;
    expect(await proposals.approve(waiting.id, { raise: true })).toMatchObject({ executed: true });
    expect(repos.autonomy.level('github.merge')).toBe('act_with_approval');
    expect(ran).toEqual(['o/r#8:agent']);
  });

  it('a level lowered while the dialog is open wins over the yes', async () => {
    const { repos, proposals, ran, dialog } = setup();
    repos.autonomy.set('github.merge', 'act_with_approval');
    const waiting = (await proposals.propose(agentMerge('o/r#9', false))).proposal;
    const lowering = new Proposals({
      repos,
      jobs: new Jobs(repos, () => {}),
      onChanged: () => {},
      confirm: async () => (repos.autonomy.set('github.merge', 'observe'), true),
    });
    lowering.register({ taskKind: 'github.merge', integration: 'github', schema: z.object({ prId: z.string() }), run: async (a) => void ran.push(a.prId) });
    await expect(lowering.approve(waiting.id)).rejects.toThrow(/set to Observe/);
    repos.autonomy.set('github.merge', 'act_with_approval');
    await expect(
      lowering.propose({
        taskKind: 'github.merge',
        action: { prId: 'o/r#10' },
        title: 'Merge',
        preview: '',
        source: { kind: 'pr', id: 'o/r#10' },
        confirmed: true,
      }),
    ).rejects.toThrow(/Observe/);
    expect(ran).toEqual([]);
    expect(dialog.asked).toEqual([]);
  });

  it('a failed execution is recorded, surfaced for agents, and rethrown', async () => {
    const { repos, proposals, notes } = setup();
    repos.autonomy.set('github.merge', 'act_and_report');
    await expect(proposals.propose(agentMerge('boom', false))).rejects.toThrow(/GitHub said no/);
    expect(repos.proposals.list()[0]).toMatchObject({ status: 'failed', errorText: 'GitHub said no' });
    expect(notes.map((n) => n.sourceKind)).toEqual(['proposal_failed']);
    expect(repos.processes.list()[0]).toMatchObject({ kind: 'proposal', status: 'failed' });
  });

  it('unknown task kinds have no executor; interrupted executions fail at startup', async () => {
    const { repos, proposals } = setup();
    repos.autonomy.set('slack.post', 'act_and_report');
    await expect(proposals.propose({ ...agentMerge('x', true), taskKind: 'slack.post' })).rejects.toThrow(/can't perform slack.post yet/);
    const p = repos.proposals.create({
      taskKind: 'github.merge',
      integration: 'github',
      title: 't',
      action: {},
      previewMd: '',
      sourceKind: 'pr',
      sourceId: null,
      agentId: null,
      actor: 'user',
      expiresAt: null,
    });
    repos.proposals.transition(p.id, ['proposed'], 'executing');
    expect(repos.proposals.recoverInterrupted()).toBe(1);
    expect(repos.proposals.get(p.id)!.status).toBe('failed');
  });
});

describe('mark all as read', () => {
  it('acknowledges every row except proposals, which still need a decision', async () => {
    const { repos, proposals } = setup();
    const inbox = new Inbox([new NotificationsSource(repos), new ProposalsSource(repos, proposals)], () => {});
    repos.notifications.create({ sourceKind: 'budget', dedupeKey: 'b1', title: 'Budget 80%' });
    repos.notifications.create({ sourceKind: 'chat', dedupeKey: 'c1', title: 'Turn failed' });
    repos.autonomy.set('github.merge', 'propose');
    await proposals.propose(agentMerge('acme/web#1', false));
    const ids = inbox.list().map((i) => i.id);
    expect(ids).toHaveLength(3);
    expect(inbox.resolveMany([...ids, 'notification:gone'])).toBe(2);
    expect(inbox.list().map((i) => i.sourceKind)).toEqual(['proposal']);
    expect(repos.proposals.list({ status: 'proposed' })).toHaveLength(1);
  });
});
