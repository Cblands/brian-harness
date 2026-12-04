import { describe, expect, it } from 'vitest';
import { errorHint } from '@shared/errorHints';
import { agentToolEvents } from '../src/main/backends/claude-cli';
import { toolSummary } from '../src/main/github/jobLog';
import { JobCancelled, Jobs, STOPPED } from '../src/main/jobs/jobs';
import { testDb } from './helpers/db';

const setup = (max = 2) => {
  const { repos } = testDb();
  let changes = 0;
  const jobs = new Jobs(repos, () => changes++, max);
  const start = (id: string, queued = true) =>
    jobs.start({ id, kind: 'pr_review', prId: 'o/r#1', title: `Review ${id}`, detail: null, target: null, args: { prId: 'o/r#1' }, queued });
  return { repos, jobs, start, changes: () => changes };
};

describe('Jobs (processes)', () => {
  it('persists processes with logs and outcomes: completed, failed (with a hint), stopped', () => {
    const { repos, start } = setup();
    const a = start('a');
    a.progress('Fetching the diff');
    a.log('detail', 'warn');
    a.end();
    const b = start('b');
    b.end({ error: 'API Error: 400 Claude Code 2.1.212 does not support this model; version 2.1.280 or newer is required.' });
    expect(repos.processes.get('a')).toMatchObject({ status: 'completed', errorText: null, progress: null });
    expect(repos.processes.get('b')).toMatchObject({ status: 'failed' });
    expect(repos.processes.logs('a').map((l) => [l.level, l.text])).toEqual([
      ['info', 'Fetching the diff'],
      ['warn', 'detail'],
      ['info', 'Completed'],
    ]);
    const bl = repos.processes.logs('b');
    expect(bl.at(-1)).toMatchObject({ level: 'warn' });
    expect(bl.at(-1)!.text).toMatch(/How to fix: .*claude-code@latest/);
    expect(repos.processes.list().map((p) => p.id)).toEqual(['b', 'a']);
  });

  it('queues beyond the concurrency limit, starts waiting jobs in order, and cancels pending ones', async () => {
    const { repos, jobs, start } = setup(2);
    const a = start('a');
    const b = start('b');
    const c = start('c');
    const d = start('d');
    const w = start('w', false); // quick writes skip the queue
    expect(jobs.list().map((j) => [j.id, j.status])).toEqual([
      ['a', 'running'],
      ['b', 'running'],
      ['c', 'pending'],
      ['d', 'pending'],
      ['w', 'running'],
    ]);
    expect(repos.processes.get('c')!.status).toBe('pending');
    jobs.cancel('d');
    await expect(d.ready).rejects.toBeInstanceOf(JobCancelled);
    d.end();
    expect(repos.processes.get('d')).toMatchObject({ status: 'stopped', errorText: STOPPED });
    a.end();
    await c.ready;
    expect(repos.processes.get('c')!.status).toBe('running');
    b.end();
    c.end();
    w.end();
    expect(jobs.list()).toEqual([]);
  });

  it('marks processes interrupted by a quit as failed, and prunes old finished ones', () => {
    const { repos, start } = setup();
    start('x');
    expect(repos.processes.recoverInterrupted()).toBe(1);
    expect(repos.processes.get('x')).toMatchObject({ status: 'failed', errorText: 'Interrupted (app quit)' });
    for (let i = 0; i < 5; i++) start(`p${i}`).end();
    expect(repos.processes.prune(3)).toBe(3);
    expect(repos.processes.list()).toHaveLength(3);
  });
});

describe('agent logs and hints', () => {
  it('extracts tool calls and failed tool results from Claude stream-json', () => {
    expect(
      agentToolEvents({
        type: 'assistant',
        message: {
          content: [
            { type: 'text', text: 'x' },
            { type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'src/a.ts' } },
          ],
        },
      }),
    ).toEqual([{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: 'src/a.ts' } }]);
    expect(
      agentToolEvents({
        type: 'user',
        message: {
          content: [
            { type: 'tool_result', tool_use_id: 't2', is_error: true, content: 'Permission denied' },
            { type: 'tool_result', tool_use_id: 't3', content: 'ok' },
          ],
        },
      }),
    ).toEqual([{ type: 'tool_result', toolUseId: 't2', output: 'Permission denied', isError: true }]);
    expect(toolSummary({ command: 'git diff --stat' })).toBe('git diff --stat');
    expect(toolSummary({ file_path: '/wt/abc/src/a.ts' }, '/wt/abc')).toBe('src/a.ts');
    expect(toolSummary({ command: 'cd /wt/abc && ls' }, '/wt/abc')).toBe('cd . && ls');
  });

  it('gives a next step for known failures', () => {
    expect(errorHint('API Error: 400 Claude Code 2.1.212 does not support this model; version 2.1.280 or newer is required.')).toMatch(
      /2\.1\.212.*2\.1\.280.*Command-line tools/,
    );
    expect(errorHint('gh is not logged in (run gh auth login)')).toMatch(/gh auth login/);
    expect(errorHint('something novel')).toBeNull();
  });
});
