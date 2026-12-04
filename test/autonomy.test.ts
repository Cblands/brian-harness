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
  it('ships every known task kind at observe on a fresh install', () => {
    const { repos } = testDb();
    const list = repos.autonomy.list();
    expect(list.map((t) => t.kind)).toEqual(TASK_KINDS.map((k) => k.kind));
    expect(TASK_KINDS.every((k) => k.def === 'observe')).toBe(true);
    expect(list.every((t) => t.autonomy === 'observe')).toBe(true);
    expect(list.find((t) => t.kind === 'slack.post')?.placeholder).toBe(true);
    expect(repos.autonomy.level('never.heard.of')).toBe('observe');
  });

  it('an existing install keeps its levels, including ones the old seeds raised', () => {
    const db = new Database(':memory:');
    migrate(db, 37);
    db.prepare(
      "INSERT INTO task_types (kind, autonomy, updated_at) VALUES ('github.thread_resolve', 'act_and_report', 1), ('github.open_pr', 'act_with_approval', 1), ('brain.write', 'act_and_report', 1)",
    ).run();
    createRepos(db).accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max', config: {} });
    migrate(db);
    const repos = createRepos(db);
    repos.autonomy.seed();
    expect(repos.autonomy.level('github.thread_resolve')).toBe('act_and_report');
    expect(repos.autonomy.level('github.open_pr')).toBe('act_with_approval');
    expect(repos.autonomy.level('brain.write')).toBe('act_and_report');
    expect(repos.autonomy.level('github.pr_approve')).toBe('observe'); // missing before: seeded at the new default
    // It has accounts, so the first-run choice never shows.
    expect(repos.settings.get('first_run_choice')).toBe('existing_install');
    // A fresh install has no choice recorded yet.
    expect(testDb().repos.settings.get('first_run_choice')).toBeNull();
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
    expect(repos.autonomy.allToObserve()).toBe(2);
    expect(repos.autonomy.list().every((t) => t.autonomy === 'observe')).toBe(true);
  });
});
