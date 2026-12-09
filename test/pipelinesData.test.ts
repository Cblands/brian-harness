import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { defaultStages } from '@shared/pipelines';
import { migrate } from '../src/main/db/db';
import { createRepos } from '../src/main/db/repos/index';
import { readGitHubSettings } from '../src/main/github/monitor';
import { prRow, testDb } from './helpers/db';

describe('pipelines data', () => {
  it('moves the local-checkout mapping from Settings › GitHub into repos', () => {
    const db = new Database(':memory:');
    migrate(db, 22);
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('github_local_repos', ?)").run(
      JSON.stringify({ 'o/a': '/x/a', 'o/b': '/x/b', 'o/c': '' }),
    );
    migrate(db);
    const repos = createRepos(db);
    expect(repos.codeRepos.list().map((r) => [r.slug, r.localPath])).toEqual([
      ['o/a', '/x/a'],
      ['o/b', '/x/b'],
    ]);
    expect(repos.settings.get('github_local_repos')).toBe('{}');
    expect(readGitHubSettings(repos).localRepos).toEqual({ 'o/a': '/x/a', 'o/b': '/x/b' });
  });

  it('seeds one default pipeline, resolves per-repo overrides, and refuses deleting the default', () => {
    const { repos } = testDb();
    const def = repos.pipelines.getDefault();
    expect(def).toMatchObject({ name: 'Default pipeline', isDefault: true, maxFixCycles: 2, autoStart: false, diversity: true, budgetUsd: null });
    expect(def.stages.map((s) => s.kind)).toEqual(['review', 'apply', 'ci_watch', 'comments', 'review', 'gate']);
    // Every stage waits for approval; the gate is a pause by itself.
    expect(def.stages.map((s) => s.pause)).toEqual([true, true, true, true, true, false]);
    expect(def.stages[5]!.params.mergeLevel).toBe('act_with_approval');
    expect(repos.pipelines.list()).toHaveLength(1);

    const quick = repos.pipelines.create({
      name: 'Quick',
      stages: defaultStages().slice(0, 2),
      maxFixCycles: 1,
      autoStart: true,
      diversity: false,
      budgetUsd: 2,
    });
    const r = repos.codeRepos.create({ slug: 'o/r', testCommand: 'npm test' });
    expect(repos.pipelines.forRepo('o/r').id).toBe(def.id);
    repos.codeRepos.update(r.id, { pipelineId: quick.id });
    expect(repos.pipelines.forRepo('o/r').id).toBe(quick.id);
    expect(repos.pipelines.forRepo('o/other').id).toBe(def.id);
    expect(() => repos.pipelines.delete(def.id)).toThrow(/default pipeline/);
    repos.pipelines.setDefault(quick.id);
    expect(repos.pipelines.getDefault().id).toBe(quick.id);
    repos.pipelines.delete(def.id);
    expect(repos.pipelines.list().map((p) => p.name)).toEqual(['Quick']);
    expect(() => repos.codeRepos.create({ slug: 'O/R' })).toThrow(/already added/);

    repos.codeRepos.setLocalPaths({ 'o/r': '/y/r', 'o/new': '/y/new' });
    expect(repos.codeRepos.bySlug('o/r')).toMatchObject({ localPath: '/y/r', testCommand: 'npm test', pipelineId: quick.id });
    repos.codeRepos.setLocalPaths({});
    expect(repos.codeRepos.localPaths()).toEqual({});
    expect(repos.codeRepos.bySlug('o/r')!.testCommand).toBe('npm test');
  });

  it('stores runs with a pipeline snapshot, carried state, costs and stage runs', () => {
    const { repos } = testDb();
    const p = repos.pipelines.getDefault();
    const run = repos.pipelineRuns.create({ pipeline: p, prId: 'o/r#1' });
    expect(run).toMatchObject({ status: 'running', currentStage: 0, cycle: 0, costUsd: 0, state: { pending: [], pushedSha: null } });
    expect(run.pipeline.stages).toHaveLength(6);
    repos.pipelines.update(p.id, { stages: [] });
    expect(repos.pipelineRuns.get(run.id)!.pipeline.stages).toHaveLength(6);

    const sr = repos.stageRuns.create({ runId: run.id, stageIndex: 0, stageKind: 'review', pass: 1, cycle: 0, providerId: 'anthropic', choice: 'default' });
    expect(sr).toMatchObject({ status: 'running', processId: sr.id, findings: null });
    expect(repos.stageRuns.interrupted().map((s) => s.id)).toEqual([sr.id]); // what a restart would find
    repos.stageRuns.addCost(sr.id, 0.25);
    repos.pipelineRuns.addCost(run.id, 0.25);
    repos.stageRuns.update(sr.id, {
      status: 'done',
      findings: [
        {
          id: 'F1',
          severity: 'blocker',
          path: 'a.ts',
          line: 3,
          body: 'bug',
          verdict: 'confirmed',
          reason: null,
          proposedFix: null,
          isNew: false,
          source: 'review',
        },
      ],
    });
    expect(repos.stageRuns.get(sr.id)).toMatchObject({ costUsd: 0.25, status: 'done', findings: [{ id: 'F1' }] });
    expect(repos.pipelineRuns.get(run.id)!.costUsd).toBe(0.25);
    expect(repos.pipelineRuns.activeForPr('o/r#1')!.id).toBe(run.id);
    repos.pipelineRuns.update(run.id, { status: 'waiting_approval', waitReason: 'Approve to start Apply fixes', state: { ...run.state, pushedSha: 'abc' } });
    expect(repos.pipelineRuns.listNeedsUser().map((r) => r.id)).toEqual([run.id]);
    repos.pipelineRuns.update(run.id, { status: 'done', finishedAt: Date.now() });
    expect(repos.pipelineRuns.activeForPr('o/r#1')).toBeNull();
    const second = repos.pipelineRuns.create({ pipeline: p, prId: 'o/r#1' });
    expect(repos.pipelineRuns.latestByOpenPr().size).toBe(0); // the PRs list asks: only open pull requests count
    repos.prs.upsert(prRow({ repo: 'o/r', number: 1, title: 'PR', authorLogin: 'me', isMine: true, headRef: 'b', headSha: 'sha' }), 1);
    expect(repos.pipelineRuns.latestByOpenPr().get('o/r#1')!.id).toBe(second.id);
    expect(repos.stageRuns.interrupted()).toHaveLength(0);
  });
});
