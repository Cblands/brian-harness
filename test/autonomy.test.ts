import { describe, expect, it } from 'vitest';
import { migrate } from '../src/main/db/db';
import Database from 'better-sqlite3';
import { createRepos } from '../src/main/db/repos/index';
import { decideLevel } from '../src/main/autonomy/autonomy';
import { TASK_KINDS } from '@shared/autonomy';
import { testDb } from './helpers/db';

/** A database at migration 14 with the old write switch set, then migrated and seeded. */
function upgradedWith(writeEnabled: string | null) {
  const db = new Database(':memory:');
  migrate(db, 14);
  if (writeEnabled !== null) db.prepare("INSERT INTO settings (key, value) VALUES ('github_write_enabled', ?)").run(writeEnabled);
  migrate(db);
  const repos = createRepos(db);
  repos.autonomy.seed();
  return { db, repos };
}

describe('autonomy dial', () => {
  it('seeds every known task kind at its default on a fresh install', () => {
    const { repos } = testDb();
    const list = repos.autonomy.list();
    expect(list.map((t) => t.kind)).toEqual(TASK_KINDS.map((k) => k.kind));
    // Raised by default: brain.write (local), and clicks that are their own approval (open a fix PR,
    // reply in or approve from review follow-up); resolving verified-fixed threads runs on its own.
    const raised: Record<string, string> = {
      'brain.write': 'act_and_report',
      'github.open_pr': 'act_with_approval',
      'github.thread_reply': 'act_with_approval',
      'github.pr_approve': 'act_with_approval',
      'github.thread_resolve': 'act_and_report',
    };
    expect(list.every((t) => t.autonomy === (raised[t.kind] ?? 'observe'))).toBe(true);
    expect(list.find((t) => t.kind === 'slack.post')?.placeholder).toBe(true);
    expect(repos.autonomy.level('never.heard.of')).toBe('observe');
  });

  it('maps the old GitHub write switch: on → act_with_approval, off → propose; removes the setting', () => {
    const on = upgradedWith('1');
    expect(on.repos.autonomy.level('github.merge')).toBe('act_with_approval');
    expect(on.repos.autonomy.level('github.pr_review_post')).toBe('act_with_approval');
    expect(on.repos.autonomy.level('slack.post')).toBe('observe');
    expect(on.repos.settings.get('github_write_enabled')).toBeNull();
    const off = upgradedWith('0');
    expect(off.repos.autonomy.level('github.push')).toBe('propose');
    const none = upgradedWith(null);
    expect(none.repos.autonomy.level('github.push')).toBe('observe');
  });

  it('decides per level; trusted agents only skip the approval click; caps only lower', () => {
    expect(decideLevel('observe', { confirmed: true })).toBe('blocked');
    expect(decideLevel('propose', { confirmed: true })).toBe('propose_only');
    expect(decideLevel('act_with_approval')).toBe('await_approval');
    expect(decideLevel('act_with_approval', { confirmed: true })).toBe('execute');
    expect(decideLevel('act_with_approval', { agent: { trusted: true } })).toBe('execute');
    expect(decideLevel('act_with_approval', { agent: { trusted: false } })).toBe('await_approval');
    expect(decideLevel('act_and_report')).toBe('execute');
    const { repos } = testDb();
    repos.autonomy.set('github.merge', 'act_and_report');
    expect(repos.autonomy.decide('github.merge', { cap: 'propose' })).toBe('propose_only');
    repos.autonomy.set('github.close', 'propose');
    expect(repos.autonomy.decide('github.close', { cap: 'act_and_report' })).toBe('propose_only');
  });

  it('the panic button sets everything to observe', () => {
    const { repos } = testDb();
    repos.autonomy.set('github.merge', 'act_and_report');
    repos.autonomy.set('github.close', 'propose');
    expect(repos.autonomy.allToObserve()).toBe(7);
    expect(repos.autonomy.list().every((t) => t.autonomy === 'observe')).toBe(true);
  });
});
