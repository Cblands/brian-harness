import { ulid } from 'ulid';
import {
  EMPTY_RUN_STATE,
  defaultStages,
  type CodeRepo,
  type CodeRepoInput,
  type Finding,
  type Pipeline,
  type PipelineInput,
  type PipelineRun,
  type PipelineRunState,
  type PipelineRunStatus,
  type PipelineStage,
  type StageKind,
  type StageRun,
} from '@shared/pipelines';
import type { DB } from '../db';
import { json, num, str, type Row } from './row';

function toPipeline(r: Row): Pipeline {
  return {
    id: String(r.id),
    name: String(r.name),
    isDefault: r.is_default === 1,
    stages: json<PipelineStage[]>(r.stages_json, []),
    maxFixCycles: Number(r.max_fix_cycles),
    autoStart: r.auto_start === 1,
    diversity: r.diversity === 1,
    budgetUsd: num(r.budget_usd),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function toRepo(r: Row): CodeRepo {
  return {
    id: String(r.id),
    slug: String(r.github_slug),
    localPath: str(r.local_path),
    defaultBranch: str(r.default_branch),
    testCommand: str(r.test_command),
    lintCommand: str(r.lint_command),
    setupCommand: str(r.setup_command),
    pipelineId: str(r.pipeline_id),
    related: (() => {
      try {
        return (JSON.parse(String(r.related_json ?? '[]')) as unknown[]).filter((x): x is string => typeof x === 'string');
      } catch {
        return [];
      }
    })(),
    source: (str(r.source) as CodeRepo['source'] | null) ?? 'manual',
    createdAt: Number(r.created_at),
  };
}

function toRun(r: Row): PipelineRun {
  return {
    id: String(r.id),
    pipelineId: str(r.pipeline_id),
    pipeline: json(r.pipeline_json, { name: 'Pipeline', stages: [], maxFixCycles: 2, diversity: true, budgetUsd: null }),
    prId: String(r.pr_id),
    status: r.status as PipelineRunStatus,
    currentStage: Number(r.current_stage),
    cycle: Number(r.cycle),
    costUsd: Number(r.cost_usd),
    waitReason: str(r.wait_reason),
    state: { ...EMPTY_RUN_STATE, ...json<Partial<PipelineRunState>>(r.state_json, {}) },
    summary: str(r.summary),
    startedAt: Number(r.started_at),
    finishedAt: num(r.finished_at),
    seenAt: num(r.seen_at),
  };
}

function toStageRun(r: Row): StageRun {
  return {
    id: String(r.id),
    runId: String(r.run_id),
    stageIndex: Number(r.stage_index),
    stageKind: r.stage_kind as StageKind,
    pass: Number(r.pass),
    cycle: Number(r.cycle),
    status: r.status as StageRun['status'],
    processId: str(r.process_id),
    noteId: str(r.note_id),
    proposalId: str(r.proposal_id),
    findings: r.findings_json ? json<Finding[]>(r.findings_json, []) : null,
    providerId: str(r.provider_id),
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    choice: str(r.choice),
    costUsd: Number(r.cost_usd),
    summary: str(r.summary),
    errorText: str(r.error_text),
    repoPath: str(r.repo_path),
    worktreePath: str(r.worktree_path),
    headSha: str(r.head_sha),
    startedAt: Number(r.started_at),
    finishedAt: num(r.finished_at),
  };
}

const ACTIVE = "('running', 'paused', 'waiting_approval')";

export function createPipelinesRepo(db: DB) {
  const pipelines = {
    list(): Pipeline[] {
      return (db.prepare('SELECT * FROM pipelines ORDER BY is_default DESC, name COLLATE NOCASE').all() as Row[]).map(toPipeline);
    },
    get(id: string): Pipeline | null {
      const r = db.prepare('SELECT * FROM pipelines WHERE id = ?').get(id) as Row | undefined;
      return r ? toPipeline(r) : null;
    },
    /** The global default; seeded once, and recreated if somehow missing. */
    getDefault(): Pipeline {
      const r = db.prepare('SELECT * FROM pipelines WHERE is_default = 1 ORDER BY created_at LIMIT 1').get() as Row | undefined;
      if (r) return toPipeline(r);
      const first = db.prepare('SELECT id FROM pipelines ORDER BY created_at LIMIT 1').get() as Row | undefined;
      if (first) {
        this.setDefault(String(first.id));
        return this.get(String(first.id))!;
      }
      return this.seedDefault();
    },
    seedDefault(): Pipeline {
      const existing = db.prepare("SELECT * FROM pipelines WHERE seed_key = 'default'").get() as Row | undefined;
      if (existing) return toPipeline(existing);
      const p = this.create(
        { name: 'Default pipeline', stages: defaultStages(), maxFixCycles: 2, autoStart: false, diversity: true, budgetUsd: null },
        'default',
      );
      this.setDefault(p.id);
      return this.get(p.id)!;
    },
    create(p: PipelineInput, seedKey: string | null = null): Pipeline {
      const id = ulid();
      const now = Date.now();
      db.prepare(
        `INSERT INTO pipelines (id, name, is_default, stages_json, max_fix_cycles, auto_start, diversity, budget_usd, seed_key, created_at, updated_at)
         VALUES (?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(id, p.name, JSON.stringify(p.stages), p.maxFixCycles, p.autoStart ? 1 : 0, p.diversity ? 1 : 0, p.budgetUsd, seedKey, now, now);
      return this.get(id)!;
    },
    update(id: string, patch: Partial<PipelineInput>): Pipeline {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown pipeline');
      const n = { ...cur, ...patch };
      db.prepare(
        'UPDATE pipelines SET name = ?, stages_json = ?, max_fix_cycles = ?, auto_start = ?, diversity = ?, budget_usd = ?, updated_at = ? WHERE id = ?',
      ).run(n.name, JSON.stringify(n.stages), n.maxFixCycles, n.autoStart ? 1 : 0, n.diversity ? 1 : 0, n.budgetUsd, Date.now(), id);
      return this.get(id)!;
    },
    setDefault(id: string): void {
      if (!this.get(id)) throw new Error('Unknown pipeline');
      db.transaction(() => {
        db.prepare('UPDATE pipelines SET is_default = 0 WHERE is_default = 1').run();
        db.prepare('UPDATE pipelines SET is_default = 1 WHERE id = ?').run(id);
      })();
    },
    /** The default can't be deleted (make another one the default first). Repos using it fall back to the default. */
    delete(id: string): void {
      const p = this.get(id);
      if (!p) return;
      if (p.isDefault) throw new Error('This is the default pipeline; make another one the default first');
      db.prepare('DELETE FROM pipelines WHERE id = ?').run(id);
    },
    /** The pipeline for a repo: its override, else the default. */
    forRepo(slug: string): Pipeline {
      const r = db.prepare('SELECT pipeline_id FROM repos WHERE github_slug = ?').get(slug) as Row | undefined;
      const own = r?.pipeline_id ? this.get(String(r.pipeline_id)) : null;
      return own ?? this.getDefault();
    },
  };

  const codeRepos = {
    list(): CodeRepo[] {
      return (db.prepare('SELECT * FROM repos ORDER BY github_slug COLLATE NOCASE').all() as Row[]).map(toRepo);
    },
    get(id: string): CodeRepo | null {
      const r = db.prepare('SELECT * FROM repos WHERE id = ?').get(id) as Row | undefined;
      return r ? toRepo(r) : null;
    },
    bySlug(slug: string): CodeRepo | null {
      const r = db.prepare('SELECT * FROM repos WHERE github_slug = ?').get(slug) as Row | undefined;
      return r ? toRepo(r) : null;
    },
    create(r: Partial<CodeRepoInput> & { slug: string; source?: CodeRepo['source'] }): CodeRepo {
      if (this.bySlug(r.slug)) throw new Error(`${r.slug} is already added`);
      const id = ulid();
      db.prepare(
        `INSERT INTO repos (id, github_slug, local_path, default_branch, test_command, lint_command, setup_command, pipeline_id, source, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        r.slug,
        r.localPath ?? null,
        r.defaultBranch ?? null,
        r.testCommand ?? null,
        r.lintCommand ?? null,
        r.setupCommand ?? null,
        r.pipelineId ?? null,
        r.source ?? 'manual',
        Date.now(),
      );
      return this.get(id)!;
    },
    update(id: string, patch: Partial<CodeRepoInput>): CodeRepo {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown repo');
      const n = { ...cur, ...patch };
      db.prepare(
        'UPDATE repos SET github_slug = ?, local_path = ?, default_branch = ?, test_command = ?, lint_command = ?, setup_command = ?, pipeline_id = ?, related_json = ? WHERE id = ?',
      ).run(n.slug, n.localPath, n.defaultBranch, n.testCommand, n.lintCommand, n.setupCommand, n.pipelineId, JSON.stringify(n.related ?? []), id);
      return this.get(id)!;
    },
    delete(id: string): void {
      db.prepare('DELETE FROM repos WHERE id = ?').run(id);
    },
    /** owner/repo → local checkout, for repos that have one. */
    localPaths(): Record<string, string> {
      return Object.fromEntries(
        (db.prepare('SELECT github_slug, local_path FROM repos WHERE local_path IS NOT NULL AND local_path != ?').all('') as Row[]).map((r) => [
          String(r.github_slug),
          String(r.local_path),
        ]),
      );
    },
    /** Replaces the local-checkout mapping (Settings › GitHub's old editor): unmapped repos keep their other settings. */
    setLocalPaths(map: Record<string, string>): void {
      db.transaction(() => {
        db.prepare('UPDATE repos SET local_path = NULL').run();
        for (const [slug, path] of Object.entries(map)) {
          const cur = this.bySlug(slug);
          if (cur) this.update(cur.id, { localPath: path });
          else this.create({ slug, localPath: path });
        }
      })();
    },
  };

  const pipelineRuns = {
    create(r: { pipeline: Pipeline; prId: string; status?: PipelineRunStatus }): PipelineRun {
      const id = ulid();
      const snapshot = {
        name: r.pipeline.name,
        stages: r.pipeline.stages,
        maxFixCycles: r.pipeline.maxFixCycles,
        diversity: r.pipeline.diversity,
        budgetUsd: r.pipeline.budgetUsd,
      };
      db.prepare(
        `INSERT INTO pipeline_runs (id, pipeline_id, pipeline_json, pr_id, status, current_stage, cycle, cost_usd, state_json, started_at)
         VALUES (?, ?, ?, ?, ?, 0, 0, 0, ?, ?)`,
      ).run(id, r.pipeline.id, JSON.stringify(snapshot), r.prId, r.status ?? 'running', JSON.stringify(EMPTY_RUN_STATE), Date.now());
      return this.get(id)!;
    },
    get(id: string): PipelineRun | null {
      const r = db.prepare('SELECT * FROM pipeline_runs WHERE id = ?').get(id) as Row | undefined;
      return r ? toRun(r) : null;
    },
    update(
      id: string,
      patch: Partial<Pick<PipelineRun, 'status' | 'currentStage' | 'cycle' | 'costUsd' | 'waitReason' | 'state' | 'summary' | 'finishedAt' | 'seenAt'>>,
    ): PipelineRun {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown pipeline run');
      const n = { ...cur, ...patch };
      db.prepare(
        `UPDATE pipeline_runs SET status = ?, current_stage = ?, cycle = ?, cost_usd = ?, wait_reason = ?, state_json = ?, summary = ?, finished_at = ?, seen_at = ? WHERE id = ?`,
      ).run(n.status, n.currentStage, n.cycle, n.costUsd, n.waitReason, JSON.stringify(n.state), n.summary, n.finishedAt, n.seenAt, id);
      return this.get(id)!;
    },
    /** Adds spend to the run (stage costs as they are recorded). */
    addCost(id: string, usd: number): void {
      if (usd) db.prepare('UPDATE pipeline_runs SET cost_usd = cost_usd + ? WHERE id = ?').run(usd, id);
    },
    forPr(prId: string, limit = 20): PipelineRun[] {
      return (db.prepare('SELECT * FROM pipeline_runs WHERE pr_id = ? ORDER BY started_at DESC, rowid DESC LIMIT ?').all(prId, limit) as Row[]).map(toRun);
    },
    /** The run in progress on a PR (running, paused or waiting), if any. */
    activeForPr(prId: string): PipelineRun | null {
      const r = db.prepare(`SELECT * FROM pipeline_runs WHERE pr_id = ? AND status IN ${ACTIVE} ORDER BY started_at DESC LIMIT 1`).get(prId) as Row | undefined;
      return r ? toRun(r) : null;
    },
    listActive(): PipelineRun[] {
      return (db.prepare(`SELECT * FROM pipeline_runs WHERE status IN ${ACTIVE} ORDER BY started_at`).all() as Row[]).map(toRun);
    },
    /** The latest run of every open pull request (for the PR table's status chips). */
    latestByOpenPr(): Map<string, PipelineRun> {
      // From the open pull requests to their runs, not over every run there has ever been.
      const rows = db
        .prepare(
          `SELECT r.* FROM prs p
           JOIN pipeline_runs r ON r.rowid = (SELECT x.rowid FROM pipeline_runs x WHERE x.pr_id = p.id ORDER BY x.started_at DESC, x.rowid DESC LIMIT 1)
           WHERE p.closed_at IS NULL`,
        )
        .all() as Row[];
      return new Map(rows.map((r) => [String(r.pr_id), toRun(r)]));
    },
    /** Runs that need the user: waiting for an approval or paused, not acknowledged. */
    listNeedsUser(): PipelineRun[] {
      return (
        db.prepare("SELECT * FROM pipeline_runs WHERE status IN ('paused', 'waiting_approval') AND seen_at IS NULL ORDER BY started_at DESC").all() as Row[]
      ).map(toRun);
    },
  };

  const stageRuns = {
    create(
      r: Pick<StageRun, 'runId' | 'stageIndex' | 'stageKind' | 'pass' | 'cycle'> & Partial<Pick<StageRun, 'providerId' | 'accountId' | 'modelId' | 'choice'>>,
    ): StageRun {
      const id = ulid();
      db.prepare(
        `INSERT INTO pipeline_stage_runs (id, run_id, stage_index, stage_kind, pass, cycle, status, process_id, provider_id, account_id, model_id, choice, started_at)
         VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        r.runId,
        r.stageIndex,
        r.stageKind,
        r.pass,
        r.cycle,
        id,
        r.providerId ?? null,
        r.accountId ?? null,
        r.modelId ?? null,
        r.choice ?? null,
        Date.now(),
      );
      return this.get(id)!;
    },
    /** The stage run that wrote a note (pipeline reviews and validations). */
    byNote(noteId: string): StageRun | null {
      const r = db.prepare('SELECT id FROM pipeline_stage_runs WHERE note_id = ? LIMIT 1').get(noteId) as { id: string } | undefined;
      return r ? this.get(r.id) : null;
    },
    get(id: string): StageRun | null {
      const r = db.prepare('SELECT * FROM pipeline_stage_runs WHERE id = ?').get(id) as Row | undefined;
      return r ? toStageRun(r) : null;
    },
    update(
      id: string,
      patch: Partial<
        Pick<
          StageRun,
          | 'status'
          | 'noteId'
          | 'proposalId'
          | 'findings'
          | 'providerId'
          | 'accountId'
          | 'modelId'
          | 'choice'
          | 'summary'
          | 'errorText'
          | 'repoPath'
          | 'worktreePath'
          | 'headSha'
          | 'finishedAt'
        >
      >,
    ): StageRun {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown stage run');
      const n = { ...cur, ...patch };
      db.prepare(
        `UPDATE pipeline_stage_runs SET status = ?, note_id = ?, proposal_id = ?, findings_json = ?, provider_id = ?, account_id = ?, model_id = ?, choice = ?,
           summary = ?, error_text = ?, repo_path = ?, worktree_path = ?, head_sha = ?, finished_at = ? WHERE id = ?`,
      ).run(
        n.status,
        n.noteId,
        n.proposalId,
        n.findings ? JSON.stringify(n.findings) : null,
        n.providerId,
        n.accountId,
        n.modelId,
        n.choice,
        n.summary,
        n.errorText,
        n.repoPath,
        n.worktreePath,
        n.headSha,
        n.finishedAt,
        id,
      );
      return this.get(id)!;
    },
    addCost(id: string, usd: number): void {
      if (usd) db.prepare('UPDATE pipeline_stage_runs SET cost_usd = cost_usd + ? WHERE id = ?').run(usd, id);
    },
    forRun(runId: string): StageRun[] {
      return (db.prepare('SELECT * FROM pipeline_stage_runs WHERE run_id = ? ORDER BY started_at, rowid').all(runId) as Row[]).map(toStageRun);
    },
    /** Stage runs left running by a quit (their jobs died with the app). */
    interrupted(): StageRun[] {
      return (db.prepare("SELECT * FROM pipeline_stage_runs WHERE status = 'running'").all() as Row[]).map(toStageRun);
    },
  };

  return { pipelines, codeRepos, pipelineRuns, stageRuns };
}
