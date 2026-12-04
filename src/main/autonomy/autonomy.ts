import { AUTONOMY_LEVELS, TASK_KINDS, autonomyRank, isAutonomyLevel, minLevel, type AutonomyLevel, type TaskTypeInfo } from '@shared/autonomy';
import type { DB } from '../db/db';

/**
 * The one place autonomy semantics are enforced:
 * - observe: no proposal is created at all (the UI hides the action);
 * - propose: a proposal is created but cannot be executed from the app;
 * - act_with_approval: executes once approved (a user's confirm on a button is the approval;
 *   a trusted agent skips the approval click);
 * - act_and_report: executes immediately, with an inbox item afterwards.
 * Agents (and later pipeline stages) may only lower a kind's level, never raise it.
 */
export type AutonomyDecision = 'blocked' | 'propose_only' | 'await_approval' | 'execute';

export class Autonomy {
  constructor(private readonly db: DB) {}

  /** Seeds known kinds at their default; existing rows (user choices, migrated) are kept. */
  seed(now = Date.now()): void {
    const ins = this.db.prepare('INSERT OR IGNORE INTO task_types (kind, autonomy, updated_at) VALUES (?, ?, ?)');
    for (const k of TASK_KINDS) ins.run(k.kind, k.def, now);
  }

  /** Adds a kind created at runtime (e.g. an MCP tool marked as a write), default observe. */
  ensure(kind: string, def: AutonomyLevel = 'observe'): void {
    this.db.prepare('INSERT OR IGNORE INTO task_types (kind, autonomy, updated_at) VALUES (?, ?, ?)').run(kind, def, Date.now());
  }

  /** Unknown kinds are observe: nothing unlisted can ever write. */
  level(kind: string): AutonomyLevel {
    const r = this.db.prepare('SELECT autonomy FROM task_types WHERE kind = ?').get(kind) as { autonomy: string } | undefined;
    return r && isAutonomyLevel(r.autonomy) ? r.autonomy : 'observe';
  }

  atLeast(kind: string, level: AutonomyLevel): boolean {
    return autonomyRank(this.level(kind)) >= autonomyRank(level);
  }

  set(kind: string, level: AutonomyLevel): void {
    if (!AUTONOMY_LEVELS.includes(level)) throw new Error(`Unknown autonomy level ${level}`);
    this.db
      .prepare(
        'INSERT INTO task_types (kind, autonomy, updated_at) VALUES (?, ?, ?) ON CONFLICT (kind) DO UPDATE SET autonomy = excluded.autonomy, updated_at = excluded.updated_at',
      )
      .run(kind, level, Date.now());
  }

  /** The panic button: every kind back to observe. */
  allToObserve(): number {
    return this.db.prepare("UPDATE task_types SET autonomy = 'observe', updated_at = ? WHERE autonomy != 'observe'").run(Date.now()).changes;
  }

  list(): TaskTypeInfo[] {
    const rows = this.db.prepare('SELECT kind, autonomy, updated_at FROM task_types ORDER BY kind').all() as {
      kind: string;
      autonomy: string;
      updated_at: number;
    }[];
    const meta = new Map<string, (typeof TASK_KINDS)[number]>(TASK_KINDS.map((k) => [k.kind, k]));
    const order = new Map<string, number>(TASK_KINDS.map((k, i) => [k.kind, i]));
    return rows
      .map((r): TaskTypeInfo => {
        const m = meta.get(r.kind);
        return {
          kind: r.kind,
          integration: m?.integration ?? r.kind.split('.')[0] ?? 'other',
          label: m?.label ?? r.kind,
          autonomy: isAutonomyLevel(r.autonomy) ? r.autonomy : 'observe',
          placeholder: !!(m && 'placeholder' in m && m.placeholder),
          updatedAt: r.updated_at,
        };
      })
      .sort((a, b) => (order.get(a.kind) ?? 1e6) - (order.get(b.kind) ?? 1e6) || a.kind.localeCompare(b.kind));
  }

  /**
   * What happens to an action of `kind` right now. `confirmed`: the user explicitly confirmed
   * this very action (the button's confirm dialog). `agent`: the action comes from an agent;
   * `cap` lowers the level (never raises it); `trusted` skips the approval click only.
   */
  decide(kind: string, opts: { confirmed?: boolean; agent?: { trusted: boolean } | null; cap?: AutonomyLevel | null } = {}): AutonomyDecision {
    const level = opts.cap ? minLevel(this.level(kind), opts.cap) : this.level(kind);
    return decideLevel(level, opts);
  }
}

export function decideLevel(level: AutonomyLevel, opts: { confirmed?: boolean; agent?: { trusted: boolean } | null } = {}): AutonomyDecision {
  switch (level) {
    case 'observe':
      return 'blocked';
    case 'propose':
      return 'propose_only';
    case 'act_with_approval':
      return opts.confirmed || opts.agent?.trusted ? 'execute' : 'await_approval';
    case 'act_and_report':
      return 'execute';
  }
}

export const OBSERVE_MESSAGE = (kind: string) => `${kind} is set to Observe: Brian does not take this action. Change it in Settings › Autonomy.`;
