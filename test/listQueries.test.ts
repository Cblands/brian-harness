import type { Alert } from '@shared/oncall';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/main/db/db';
import { createRepos, type Repos } from '../src/main/db/repos/index';
import { listPrItems } from '../src/main/github/prList';
import type { OnCallMonitor } from '../src/main/oncall/monitor';
import { OnCall } from '../src/main/oncall/oncall';
import { Runbooks } from '../src/main/oncall/runbooks';
import { countStatements, prRow } from './helpers/db';

// The PRs tab and the On-call view load their whole list on every change. These tests hold the two
// lists to a number of statements that does not depend on how many rows they show: each kind of
// data a row carries is read with one query for all rows.

function setup() {
  const db = openDatabase(':memory:');
  const ran = countStatements(db);
  const repos = createRepos(db);
  /** How many statements `f` runs. */
  const statements = (f: () => unknown) => {
    const before = ran.n;
    f();
    return ran.n - before;
  };
  return { db, repos, statements };
}

const id = (n: number) => `acme/web#${n}`;

function addPr(repos: Repos, n: number, mine: boolean) {
  const pr = prRow({
    repo: 'acme/web',
    number: n,
    title: `PR ${n}`,
    authorLogin: mine ? 'me' : 'teammate',
    isMine: mine,
    headRef: `b${n}`,
    headSha: `head${n}`,
  });
  repos.prs.upsert(pr, 1000 + n);
  return pr;
}

function review(repos: Repos, prId: string, headSha: string, status: 'done' | 'error') {
  const r = repos.prReviews.create({ prId, headSha, personaId: null, truncated: false });
  return repos.prReviews.update(r.id, { status });
}

describe('the PRs list', () => {
  it('carries each pull request’s latest review, follow-up, comment review and conflict resolution', () => {
    const { repos } = setup();
    addPr(repos, 1, false);
    addPr(repos, 2, true);
    addPr(repos, 3, false);
    review(repos, id(1), 'old', 'done');
    const second = review(repos, id(1), 'head1', 'done');
    const failed = review(repos, id(1), 'head1', 'error'); // the latest, and not a finished one
    for (const state of ['needs_you', 'resolved', 'waiting'] as const) {
      const t = repos.reviewThreads.create({
        prId: id(1),
        reviewId: second.id,
        draftCommentId: null,
        path: 'a.ts',
        line: 1,
        body: 'b',
        severity: null,
        kind: null,
        checkedHead: null,
      });
      repos.reviewThreads.update(t.id, { state });
    }
    review(repos, id(3), 'an-older-head', 'done');
    repos.commentReviews.create({ prId: id(2), headSha: 'head2' });
    const latestComments = repos.commentReviews.create({ prId: id(2), headSha: 'head2' });
    const conflict = repos.conflicts.create({ prId: id(2), headRef: 'b2', baseRef: 'main', headSha: 'head2', accountId: null, modelId: null });
    repos.prs.setUnresolved(id(2), 4, 5);

    const rows = new Map(listPrItems(repos).map((r) => [r.number, r]));
    expect(rows.get(1)).toMatchObject({
      latestReview: { id: failed.id, status: 'error' },
      priorReviews: 2,
      reviewOutdated: false, // the latest finished review looked at this head
      followUp: { needsYou: 1, tracked: 3, ready: false },
      latestCommentReview: null,
      latestConflictResolution: null,
    });
    expect(rows.get(2)).toMatchObject({
      latestReview: null,
      priorReviews: 0,
      reviewOutdated: false,
      followUp: null,
      unresolvedThreads: 4,
      latestCommentReview: { id: latestComments.id, status: 'running' },
      latestConflictResolution: { id: conflict.id, status: 'running', progress: 'Starting' },
    });
    expect(rows.get(3)).toMatchObject({ priorReviews: 0, reviewOutdated: true, unresolvedThreads: null });
  });

  it('says follow-up is ready when every followed thread is resolved or skipped', () => {
    const { repos } = setup();
    addPr(repos, 1, false);
    const r = review(repos, id(1), 'head1', 'done');
    for (const state of ['resolved', 'skipped'] as const) {
      const t = repos.reviewThreads.create({
        prId: id(1),
        reviewId: r.id,
        draftCommentId: null,
        path: 'a.ts',
        line: 1,
        body: 'b',
        severity: null,
        kind: null,
        checkedHead: null,
      });
      repos.reviewThreads.update(t.id, { state });
    }
    expect(listPrItems(repos)[0]!.followUp).toEqual({ needsYou: 0, tracked: 2, ready: true });
  });

  it('runs the same number of statements for 60 pull requests as for 6', () => {
    const fill = (n: number) => {
      const { repos, statements } = setup();
      for (let i = 1; i <= n; i++) {
        const pr = addPr(repos, i, i % 3 === 0);
        const r = review(repos, pr.id, 'old', 'done');
        review(repos, pr.id, `head${i}`, 'done');
        repos.reviewThreads.create({
          prId: pr.id,
          reviewId: r.id,
          draftCommentId: null,
          path: 'a.ts',
          line: 1,
          body: 'b',
          severity: null,
          kind: null,
          checkedHead: null,
        });
        if (pr.isMine) {
          repos.commentReviews.create({ prId: pr.id, headSha: null });
          repos.conflicts.create({ prId: pr.id, headRef: pr.headRef!, baseRef: 'main', headSha: null, accountId: null, modelId: null });
        }
      }
      let rows = 0;
      const ran = statements(() => (rows = listPrItems(repos).length));
      expect(rows).toBe(n);
      return ran;
    };
    const few = fill(6);
    expect(fill(60)).toBe(few);
    expect(few).toBeLessThan(12);
  });
});

function alert(n: number, over: Partial<Alert> = {}) {
  return {
    id: `a${n}`,
    tinyId: String(n),
    alias: null,
    message: `Disk full on host-${n}`,
    description: null,
    priority: 'P3' as const,
    status: 'open' as const,
    acknowledged: true,
    acknowledgedBy: null,
    owner: 'me@example.com',
    responders: [],
    tags: [],
    source: 'node',
    details: {},
    entity: null,
    count: 1,
    createdAt: 1000 + n,
    updatedAt: 1000 + n,
    scope: 'mine' as const,
    ...over,
  };
}

function oncallOn(repos: Repos) {
  const oncall = new OnCall({
    repos,
    secrets: { get: () => null, set: () => {}, delete: () => {} },
    monitor: { onCall: { onCall: true }, state: {} } as unknown as OnCallMonitor,
    reschedule: () => {},
    onChanged: () => {},
  });
  const runbooks = new Runbooks(repos);
  oncall.decorations = {
    runbookPicker: () => {
      const pick = runbooks.picker();
      return (a) => {
        const r = pick(a);
        return r ? { id: r.id, name: r.name } : null;
      };
    },
  };
  return oncall;
}

describe('the alerts list', () => {
  it('carries each alert’s standing incident, the investigation it shares with that incident, and its fix', () => {
    const { repos } = setup();
    const now = Date.now();
    for (const n of [1, 2, 3, 4]) repos.alerts.upsert(alert(n), now);
    const one = repos.incidents.assign(alert(1), 'disk', 3_600_000, now).incident;
    repos.incidents.assign(alert(2), 'disk', 3_600_000, now);
    const other = repos.incidents.assign(alert(3), 'memory', 3_600_000, now).incident;
    repos.incidents.merge(other.id, one.id); // alert 3's incident was merged into the first
    const inv = repos.investigations.create({ alertId: 'a1', runbookId: null, trigger: 'auto' }, now);
    repos.investigations.update(inv.id, { status: 'done', verdict: 'needs_human' });
    repos.incidents.setInvestigation(one.id, inv.id);
    const incidentFix = repos.alertFixes.create(
      { alertId: 'a1', incidentId: one.id, investigationId: inv.id, trigger: 'manual', accountId: null, modelId: null },
      now,
    );
    const ownInv = repos.investigations.create({ alertId: 'a4', runbookId: null, trigger: 'manual' }, now);
    const ownFix = repos.alertFixes.create({ alertId: 'a4', incidentId: null, investigationId: null, trigger: 'manual', accountId: null, modelId: null }, now);

    const oncall = oncallOn(repos);
    const rows = new Map(oncall.list().map((r) => [r.id, r]));
    for (const a of ['a1', 'a2', 'a3']) {
      expect(rows.get(a), a).toMatchObject({
        incident: { id: one.id },
        investigation: { id: inv.id, alertId: 'a1', verdict: 'needs_human' },
        fix: { id: incidentFix.id },
      });
    }
    expect(rows.get('a4')).toMatchObject({ incident: null, investigation: { id: ownInv.id, status: 'running' }, fix: { id: ownFix.id } });
    expect(rows.get('a1')!.runbook).not.toBeNull(); // the default runbook
    expect(oncall.detail('a3').alert).toEqual(rows.get('a3'));
    // The badge: a1 has an investigation that needs a human; a2, a3 and a4 are acknowledged and quiet.
    expect(oncall.attention()).toBe(1);
  });

  it('runs the same number of statements for 80 alerts as for 8, and so does the badge count', () => {
    const fill = (n: number) => {
      const { repos, statements } = setup();
      const now = Date.now();
      for (let i = 1; i <= n; i++) {
        const a = alert(i);
        repos.alerts.upsert(a, now);
        if (i % 2) repos.incidents.assign(a, `fp-${i % 5}`, 3_600_000, now);
        if (i % 4 === 0) repos.investigations.create({ alertId: a.id, runbookId: null, trigger: 'auto' }, now);
        if (i % 8 === 0)
          repos.alertFixes.create({ alertId: a.id, incidentId: null, investigationId: null, trigger: 'manual', accountId: null, modelId: null }, now);
      }
      const oncall = oncallOn(repos);
      let rows = 0;
      const list = statements(() => (rows = oncall.list().length));
      expect(rows).toBe(n);
      return { list, badge: statements(() => oncall.attention()) };
    };
    const few = fill(8);
    expect(fill(80)).toEqual(few);
    expect(few.list).toBeLessThan(12);
    expect(few.badge).toBeLessThan(5);
  });
});

describe('lookups that used to read a whole table', () => {
  /**
   * The plan SQLite chooses for the statement like `which` that `run` prepares. It is the repository's own
   * text, so a change to the query is what gets explained; a copy of it here would go on passing.
   */
  const planOf = (db: ReturnType<typeof openDatabase>, which: RegExp, run: () => unknown) => {
    const prepare = db.prepare.bind(db);
    let asked: { sql: string; args: unknown[] } | undefined;
    db.prepare = ((sql: string) => {
      const st = prepare(sql);
      if (!which.test(sql)) return st;
      // The values count as well as the text: SQLite plans a range by how much of the table it covers.
      const keep = (args: unknown[]) => void (asked = { sql, args });
      return {
        run: (...a: unknown[]) => (keep(a), st.run(...a)),
        all: (...a: unknown[]) => (keep(a), st.all(...a)),
        get: (...a: unknown[]) => (keep(a), st.get(...a)),
      };
    }) as typeof db.prepare;
    run();
    db.prepare = prepare;
    if (!asked) throw new Error(`no statement like ${which} was run`);
    return (prepare(`EXPLAIN QUERY PLAN ${asked.sql}`).all(...asked.args) as { detail: string }[]).map((r) => r.detail).join(' | ');
  };

  it('use an index: unfinished messages, recently closed alerts, unseen agent runs', () => {
    const { db, repos } = setup();
    const ids = JSON.stringify(Array.from({ length: 2000 }, (_, i) => i + 1));
    db.prepare(
      "INSERT INTO alerts (id, message, priority, status, created_at, updated_at, last_seen_at, closed_at) SELECT 'old' || value, 'm', 'P3', 'closed', value, value, value, value FROM json_each(?)",
    ).run(ids);
    db.exec('ANALYZE');
    expect(planOf(db, /^UPDATE messages SET status = 'aborted'/, () => repos.messages.recoverInterrupted())).toContain('messages_unfinished');
    const recent = planOf(db, /FROM alerts WHERE .* closed_at > \?/, () => repos.alerts.listRecent());
    expect(recent).toContain('alerts_closed');
    expect(recent).not.toMatch(/SCAN alerts/);
    expect(planOf(db, /FROM agent_runs WHERE seen_at IS NULL/, () => repos.agentRuns.listAttention())).toContain('agent_runs_unseen');
  });

  it('proposals are filtered by the columns that were asked for', () => {
    const { db, repos } = setup();
    const add = (sourceKind: string, sourceId: string) =>
      repos.proposals.create({
        taskKind: 'github.merge',
        integration: 'github',
        title: sourceId,
        action: {},
        previewMd: '',
        sourceKind,
        sourceId,
        agentId: null,
        actor: 'user',
        expiresAt: null,
      });
    const alert = add('alert', 'A1');
    const decided = add('alert', 'A2');
    const pr = add('pr', 'acme/web#7');
    repos.proposals.transition(decided.id, ['proposed'], 'rejected');
    const ids = (opts?: Parameters<typeof repos.proposals.list>[0]) => repos.proposals.list(opts).map((p) => p.id);
    expect(ids({ status: 'proposed', sourceKind: 'alert' })).toEqual([alert.id]);
    expect(ids({ sourceKind: 'alert' }).sort()).toEqual([alert.id, decided.id].sort());
    expect(ids({ sourceId: 'acme/web#7' })).toEqual([pr.id]);
    expect(ids()).toHaveLength(3);
    expect(planOf(db, /FROM action_proposals WHERE status = \? AND source_kind = \?/, () => ids({ status: 'proposed', sourceKind: 'alert' }))).toMatch(
      /USING INDEX action_proposals_/,
    );
  });
});
