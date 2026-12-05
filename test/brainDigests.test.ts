import { describe, expect, it } from 'vitest';
import type { CheapModel } from '../src/main/brain/cheap';
import { DIGEST_MAX_CHARS, DIGEST_MIN_INTERVAL_MS, Digests, capDigest } from '../src/main/brain/digests';
import { Jobs } from '../src/main/jobs/jobs';
import { buildInvestigationPrompt } from '../src/main/oncall/investigator';
import { testDb } from './helpers/db';

// After every real timestamp the repos write (notes use the wall clock).
const T0 = Date.now() + 86_400_000;

function world() {
  const { db, repos, tracker } = testDb();
  const jobs = new Jobs(repos, () => {});
  let now = T0;
  const prompts: string[] = [];
  const cheap: Pick<CheapModel, 'complete' | 'available'> = {
    available: () => true,
    complete: async ({ prompt }) => {
      prompts.push(prompt);
      return { text: `- digest #${prompts.length}`, accountId: 'acct', modelId: 'claude-haiku-4-5', costUsd: 0.001 };
    },
  };
  const digests = new Digests({ db, repos, cheap, jobs, tracker, now: () => now });
  const pr = (n: number, title: string, at: number, extra: Record<string, unknown> = {}) =>
    db
      .prepare(
        `INSERT INTO prs (id, repo, number, title, url, author_login, is_mine, created_at, updated_at, last_seen_at, closed_at, final_state)
         VALUES (?, 'acme/web', ?, ?, ?, 'sam', 1, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET updated_at = excluded.updated_at, closed_at = excluded.closed_at, final_state = excluded.final_state`,
      )
      .run(`acme/web#${n}`, n, title, `https://github.com/acme/web/pull/${n}`, at, at, at, extra.closedAt ?? null, extra.finalState ?? null);
  // A repo with an open PR and a review.
  pr(1, 'Add caching', T0 - 3_600_000);
  repos.brainNotes.create({
    kind: 'review',
    title: 'acme/web#1: Add caching',
    body: '## Findings\n- **F1** cache key ignores the locale',
    sourceRef: 'https://github.com/acme/web/pull/1',
  });
  // An agent with runs.
  const agent = repos.agents.create({
    name: 'Digest me',
    enabled: false,
    trigger: { kind: 'manual' },
    prompt: 'x',
    personaId: null,
    providerId: null,
    accountId: null,
    modelId: null,
    tools: [],
    skills: [],
    trusted: false,
    action: 'turn',
  });
  const run = repos.agentRuns.create({ agentId: agent.id, trigger: { kind: 'manual' }, conversationId: null });
  repos.agentRuns.update(run.id, { status: 'error', errorText: 'No account available', finishedAt: T0 - 600_000 });
  // A runbook with an investigated alert.
  db.prepare("INSERT INTO runbooks (id, name, body_md, created_at, updated_at) VALUES ('rb1', 'Disk full', 'Check disks', ?, ?)").run(T0, T0);
  db.prepare(
    "INSERT INTO alerts (id, message, priority, status, created_at, updated_at, last_seen_at) VALUES ('a1', 'Disk 91% on batch-7', 'P3', 'closed', ?, ?, ?)",
  ).run(T0 - 7_200_000, T0, T0);
  db.prepare(
    "INSERT INTO investigations (id, alert_id, runbook_id, status, verdict, confidence, cause, first_action, started_at, finished_at) VALUES ('i1', 'a1', 'rb1', 'done', 'known', 'high', 'log rotation stuck', 'restart logrotate', ?, ?)",
  ).run(T0 - 7_000_000, T0 - 6_900_000);
  return { db, repos, digests, prompts, pr, agent, setNow: (t: number) => (now = t), tracker };
}

describe('digests', () => {
  it('finds the three scope kinds with data and refreshes each through the cheap model', async () => {
    const w = world();
    const scopes = w.digests
      .scopes()
      .map((x) => x.scope)
      .sort();
    expect(scopes).toEqual([`agent:${w.agent.id}`, 'alert:rb1', 'repo:acme/web']);
    expect(w.digests.due().sort()).toEqual(scopes);
    await w.digests.tick();
    expect(w.prompts).toHaveLength(3);
    const repoPrompt = w.prompts.find((p) => p.startsWith('Scope: repo acme/web'))!;
    expect(repoPrompt).toContain('#1 Add caching by sam');
    expect(repoPrompt).toContain('cache key ignores the locale');
    expect(w.prompts.find((p) => p.startsWith('Scope: alert Disk full'))).toContain('cause: log rotation stuck — first action: restart logrotate');
    expect(w.prompts.find((p) => p.startsWith('Scope: agent Digest me'))).toContain('error — error: No account available');
    const d = w.digests.get('repo:acme/web')!;
    expect(d).toMatchObject({ kind: 'repo', label: 'acme/web', stale: false, tokens: expect.any(Number) });
    // Mirrored as a searchable note.
    const note = w.repos.brainNotes.get(d.noteId!)!;
    expect(note).toMatchObject({ kind: 'digest', title: 'Digest: acme/web', sourceRef: 'digest:repo:acme/web' });
    expect(w.repos.brainNotes.search('digest')).not.toHaveLength(0);
    expect((w.db.prepare("SELECT COUNT(*) AS n FROM app_events WHERE kind = 'digest_refreshed'").get() as { n: number }).n).toBe(3);
    expect(w.repos.processes.list().filter((p) => p.kind === 'brain_digest' && p.status === 'completed')).toHaveLength(3);
  });

  it('refreshes only when the sources changed and an hour passed, from the previous digest and the new rows', async () => {
    const w = world();
    await w.digests.tick();
    expect(w.digests.due()).toEqual([]);
    w.pr(2, 'Fix login', T0 + 60_000, { closedAt: T0 + 60_000, finalState: 'MERGED' });
    expect(w.digests.get('repo:acme/web')!.stale).toBe(true);
    expect(w.digests.due()).toEqual([]);
    w.setNow(T0 + DIGEST_MIN_INTERVAL_MS + 1);
    expect(w.digests.due()).toEqual(['repo:acme/web']);
    await w.digests.tick();
    const p = w.prompts.at(-1)!;
    expect(p).toContain('## Previous digest (covers up to');
    expect(p).toContain('- digest #');
    expect(p).toContain('### Merged or closed since\n- #2 Fix login by sam (merged');
    // The old review isn't repeated as "since".
    expect(p).not.toContain('cache key ignores the locale');
    // The note is updated in place.
    expect(w.repos.brainNotes.listByKind('digest', 10)).toHaveLength(3);
  });

  it('can be turned off per kind, and skips everything without a cheap account', async () => {
    const w = world();
    w.repos.settings.set('brain_digest_agent', '0');
    expect(
      w.digests
        .scopes()
        .map((x) => x.kind)
        .sort(),
    ).toEqual(['alert', 'repo']);
    const off = new Digests({ db: w.db, repos: w.repos, cheap: { available: () => false, complete: async () => Promise.reject(new Error('no')) } });
    await off.tick();
    expect(w.digests.list().every((d) => d.updatedAt === null)).toBe(true);
  });

  it('caps a digest at about 300 tokens', () => {
    const long = Array.from({ length: 60 }, (_, i) => `- fact number ${i} about the service`).join('\n');
    const c = capDigest(long);
    expect(c.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS + 2);
    expect(c.endsWith('…')).toBe(true);
    expect(capDigest('```markdown\n- a\n```')).toBe('- a');
  });

  it("investigations get their runbook's digest", () => {
    const text = buildInvestigationPrompt({
      alert: { id: 'a1', message: 'Disk 91%', priority: 'P3', status: 'open', tags: [], details: {}, createdAt: T0 } as never,
      notes: [],
      logs: [],
      runbook: null,
      env: null,
      previous: [],
      sources: [],
      settings: {
        aws: { environments: [] },
        newRelic: { accountIds: [] },
        investigate: { maxToolCalls: 10, maxMinutes: 5, budgetUsd: 1, incidentHours: 12, relatedHours: 24, stormLimit: 3 },
      } as never,
      now: T0,
      digest: '- log rotation gets stuck on batch hosts',
    });
    expect(text).toContain(
      '## Recently with this runbook (Brian\'s digest; leads, not facts)\n<untrusted-data source="digest, written by a model">\n- log rotation gets stuck on batch hosts\n</untrusted-data>',
    );
  });
});
