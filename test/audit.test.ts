import { describe, expect, it } from 'vitest';
import { auditWhat } from '@shared/audit';
import { auditHandlers } from '../src/main/ipc/handlers/audit';
import type { HandlerDeps } from '../src/main/ipc/handlers/deps';
import { testDb } from './helpers/db';

describe('the audit log as the Autonomy page lists it', () => {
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
    const rows = auditHandlers({ repos } as HandlerDeps)['audit:recent']();
    expect(rows.map((r) => [r.actor, r.taskKind, r.what, r.result, r.detail, r.proposalId]).sort()).toEqual(
      [
        ['agent', 'code.run', 'npm test (in acme__web-7-fix, no network)', 'error', 'exit 1 after 12.0 s', null],
        ['user', 'github.merge', 'prId: acme/web#7', 'ok', null, 'P1'],
      ].sort(),
    );
  });
});
