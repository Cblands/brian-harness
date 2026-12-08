import { afterEach, describe, expect, it, vi } from 'vitest';
import { AUDIT_PAGE, auditWhat, type AuditEntry } from '@shared/audit';
import { auditHandlers } from '../src/main/ipc/handlers/audit';
import type { HandlerDeps } from '../src/main/ipc/handlers/deps';
import { testDb } from './helpers/db';

describe('the audit log as the Autonomy page lists it', () => {
  afterEach(() => vi.useRealTimers());

  it('says what each row did in one line: a command as the command, a write by its fields', () => {
    expect(auditWhat('code.run', { command: 'npm test', checkout: 'acme__web-7-fix', network: false })).toBe('npm test (in acme__web-7-fix, no network)');
    expect(auditWhat('code.run', { command: 'npm ci', checkout: 'acme__web-7-fix', network: true })).toBe('npm ci (in acme__web-7-fix, with network)');
    // Short fields first, so the pull request and the commit come before a long body.
    expect(auditWhat('github.pr_review_post', { prId: 'acme/web#7', body: 'A long review body. '.repeat(40), event: 'COMMENT' })).toMatch(
      /^event: COMMENT · prId: acme\/web#7 · body: A long review body\. .*…$/,
    );
    // What a row stores can come from a pull request or an alert: it stays one line.
    expect(auditWhat('github.thread_reply', { body: 'done\n\n## Kind\ncode.run' })).not.toContain('\n');
    expect(auditWhat('brian.clear_brain', null)).toBe('');
  });

  it('lists the newest rows first, with who asked and how it ended', () => {
    const { repos } = testDb();
    repos.audit.record({ actor: 'user', taskKind: 'github.merge', integration: 'github', action: { prId: 'acme/web#7' }, result: 'ok', proposalId: 'P1' });
    repos.audit.record({
      actor: 'agent',
      taskKind: 'code.run',
      integration: 'code',
      action: { command: 'npm test', checkout: 'acme__web-7-fix', network: false },
      result: 'error',
      detail: 'exit 1 after 12.0 s',
    });
    const rows = auditHandlers({ repos } as HandlerDeps)['audit:recent'](undefined);
    expect(rows.map((r) => [r.actor, r.taskKind, r.what, r.result, r.detail, r.proposalId]).sort()).toEqual(
      [
        ['agent', 'code.run', 'npm test (in acme__web-7-fix, no network)', 'error', 'exit 1 after 12.0 s', null],
        ['user', 'github.merge', 'prId: acme/web#7', 'ok', null, 'P1'],
      ].sort(),
    );
  });

  it('pages back through the whole log, a page at a time, without repeating or missing a row', () => {
    const { repos } = testDb();
    // Written in a burst, so many rows share a millisecond: the page boundary must still be exact.
    const total = AUDIT_PAGE * 2 + 50;
    for (let i = 0; i < total; i++)
      repos.audit.record({ actor: 'agent', taskKind: 'code.run', integration: 'code', action: { command: `npm test -- ${i}` }, result: 'ok' });
    const recent = auditHandlers({ repos } as HandlerDeps)['audit:recent'];
    const pages: AuditEntry[][] = [recent(undefined)];
    while (pages.at(-1)!.length === AUDIT_PAGE) {
      const last = pages.at(-1)!.at(-1)!;
      pages.push(recent({ before: { at: last.at, id: last.id } }));
    }
    expect(pages.map((p) => p.length)).toEqual([AUDIT_PAGE, AUDIT_PAGE, 50]);
    const all = pages.flat();
    expect(new Set(all.map((r) => r.id)).size).toBe(total);
    expect(all.map((r) => r.at)).toEqual([...all.map((r) => r.at)].sort((a, b) => b - a));
  });

  it('searches every row of the log, not only the newest page, for rows that hold every word', () => {
    const { repos } = testDb();
    const recent = auditHandlers({ repos } as HandlerDeps)['audit:recent'];
    // Three rows from an hour ago, then more than a page of newer ones.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 3_600_000 });
    repos.audit.record({ actor: 'user', taskKind: 'github.merge', integration: 'github', action: { prId: 'acme/web#7' }, result: 'ok' });
    repos.audit.record({
      actor: 'agent',
      taskKind: 'github.thread_reply',
      integration: 'github',
      action: { prId: 'acme/api#9', body: 'say "100%" is_done' },
      result: 'ok',
    });
    repos.audit.record({
      actor: 'agent',
      taskKind: 'code.run',
      integration: 'code',
      action: { command: 'npm ci' },
      result: 'error',
      detail: 'exit 1 after 3.0 s',
    });
    vi.useRealTimers();
    for (let i = 0; i < AUDIT_PAGE + 5; i++)
      repos.audit.record({ actor: 'agent', taskKind: 'opsgenie.ack', integration: 'opsgenie', action: { alertId: `A${i}` }, result: 'ok' });
    const kinds = (query: string) =>
      recent({ query })
        .map((r) => r.taskKind)
        .sort();

    expect(recent(undefined).some((r) => r.taskKind === 'github.merge')).toBe(false);
    expect(kinds('acme/web#7')).toEqual(['github.merge']);
    // Any case, any order, every word; who asked and how it ended are words too.
    expect(kinds('GITHUB acme')).toEqual(['github.merge', 'github.thread_reply']);
    expect(kinds('acme brian')).toEqual(['github.thread_reply']);
    expect(kinds('you')).toEqual(['github.merge']);
    expect(kinds('failed')).toEqual(['code.run']);
    expect(kinds('exit 1')).toEqual(['code.run']);
    expect(kinds('acme opsgenie')).toEqual([]);
    // A percent sign, an underscore and a quote are looked for as themselves.
    expect(kinds('100%')).toEqual(['github.thread_reply']);
    expect(kinds('10%0')).toEqual([]);
    expect(kinds('is_done')).toEqual(['github.thread_reply']);
    expect(kinds('isXdone')).toEqual([]);
    expect(kinds('"100%"')).toEqual(['github.thread_reply']);
    // A search pages like the log does.
    const first = recent({ query: 'opsgenie.ack' });
    const rest = recent({ query: 'opsgenie.ack', before: { at: first.at(-1)!.at, id: first.at(-1)!.id } });
    expect([first.length, rest.length]).toEqual([AUDIT_PAGE, 5]);
    expect(recent({ query: '   ' })).toHaveLength(AUDIT_PAGE);
  });
});
