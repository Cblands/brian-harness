import { ulid } from 'ulid';
import { AGENT_ACTIONS, type Agent, type AgentInput, type AgentRun, type AgentRunTrigger, type AgentTrigger } from '@shared/agents';
import type { DB } from '../db';
import { num, str, type Row } from './row';

function toAgent(r: Row): Agent {
  return {
    id: String(r.id),
    name: String(r.name),
    enabled: r.enabled === 1,
    trigger: JSON.parse(String(r.trigger_json)) as AgentTrigger,
    prompt: String(r.prompt),
    personaId: str(r.persona_id),
    providerId: str(r.provider_id),
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    tools: JSON.parse(String(r.tools_json)) as string[],
    skills: JSON.parse(String(r.skills_json)) as string[],
    trusted: r.trusted === 1,
    action: (AGENT_ACTIONS as readonly string[]).includes(String(r.action)) ? (r.action as Agent['action']) : 'turn',
    context: r.context_mode === 'off' ? 'off' : 'auto',
    seedKey: str(r.seed_key),
    conversationId: str(r.conversation_id),
    lastRunAt: num(r.last_run_at),
    nextRunAt: num(r.next_run_at),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function toRun(r: Row): AgentRun {
  return {
    id: String(r.id),
    agentId: String(r.agent_id),
    trigger: JSON.parse(String(r.trigger_json)) as AgentRunTrigger,
    processId: str(r.process_id),
    conversationId: str(r.conversation_id),
    messageId: str(r.message_id),
    status: r.status as AgentRun['status'],
    needsAttention: r.needs_attention === 1,
    summary: str(r.summary),
    errorText: str(r.error_text),
    startedAt: Number(r.started_at),
    finishedAt: num(r.finished_at),
    seenAt: num(r.seen_at),
  };
}

export function createAgentsRepo(db: DB) {
  const agents = {
    list(): Agent[] {
      return (db.prepare('SELECT * FROM agents ORDER BY name COLLATE NOCASE').all() as Row[]).map(toAgent);
    },
    get(id: string): Agent | null {
      const r = db.prepare('SELECT * FROM agents WHERE id = ?').get(id) as Row | undefined;
      return r ? toAgent(r) : null;
    },
    create(a: AgentInput & { seedKey?: string | null }): Agent {
      const id = ulid();
      const now = Date.now();
      db.prepare(
        `INSERT INTO agents (id, name, enabled, trigger_json, prompt, persona_id, provider_id, account_id, model_id, tools_json, skills_json, trusted, action, context_mode, seed_key, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        a.name,
        a.enabled ? 1 : 0,
        JSON.stringify(a.trigger),
        a.prompt,
        a.personaId,
        a.providerId,
        a.accountId,
        a.modelId,
        JSON.stringify(a.tools),
        JSON.stringify(a.skills),
        a.trusted ? 1 : 0,
        a.action,
        a.context ?? 'auto',
        a.seedKey ?? null,
        now,
        now,
      );
      return this.get(id)!;
    },
    update(id: string, patch: Partial<AgentInput>): Agent {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown agent');
      const n = { ...cur, ...patch };
      db.prepare(
        `UPDATE agents SET name = ?, enabled = ?, trigger_json = ?, prompt = ?, persona_id = ?, provider_id = ?, account_id = ?, model_id = ?,
           tools_json = ?, skills_json = ?, trusted = ?, action = ?, context_mode = ?, updated_at = ? WHERE id = ?`,
      ).run(
        n.name,
        n.enabled ? 1 : 0,
        JSON.stringify(n.trigger),
        n.prompt,
        n.personaId,
        n.providerId,
        n.accountId,
        n.modelId,
        JSON.stringify(n.tools),
        JSON.stringify(n.skills),
        n.trusted ? 1 : 0,
        n.action,
        n.context,
        Date.now(),
        id,
      );
      return this.get(id)!;
    },
    delete(id: string): void {
      db.prepare('DELETE FROM agents WHERE id = ?').run(id);
    },
    setConversation(id: string, conversationId: string): void {
      db.prepare('UPDATE agents SET conversation_id = ? WHERE id = ?').run(conversationId, id);
    },
    setTimes(id: string, t: { lastRunAt?: number | null; nextRunAt?: number | null }): void {
      const cur = this.get(id);
      if (!cur) return;
      db.prepare('UPDATE agents SET last_run_at = ?, next_run_at = ? WHERE id = ?').run(
        t.lastRunAt !== undefined ? t.lastRunAt : cur.lastRunAt,
        t.nextRunAt !== undefined ? t.nextRunAt : cur.nextRunAt,
        id,
      );
    },
    bySeedKey(key: string): Agent | null {
      const r = db.prepare('SELECT * FROM agents WHERE seed_key = ?').get(key) as Row | undefined;
      return r ? toAgent(r) : null;
    },
  };

  const agentRuns = {
    create(r: { agentId: string; trigger: AgentRunTrigger; conversationId: string | null; id?: string }): AgentRun {
      const id = r.id ?? ulid();
      db.prepare(
        `INSERT INTO agent_runs (id, agent_id, trigger_json, process_id, conversation_id, status, started_at) VALUES (?, ?, ?, ?, ?, 'pending', ?)`,
      ).run(id, r.agentId, JSON.stringify(r.trigger), id, r.conversationId, Date.now());
      return this.get(id)!;
    },
    get(id: string): AgentRun | null {
      const r = db.prepare('SELECT * FROM agent_runs WHERE id = ?').get(id) as Row | undefined;
      return r ? toRun(r) : null;
    },
    update(
      id: string,
      patch: Partial<Pick<AgentRun, 'status' | 'messageId' | 'conversationId' | 'needsAttention' | 'summary' | 'errorText' | 'finishedAt' | 'seenAt'>>,
    ): AgentRun {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown agent run');
      const n = { ...cur, ...patch };
      db.prepare(
        `UPDATE agent_runs SET status = ?, message_id = ?, conversation_id = ?, needs_attention = ?, summary = ?, error_text = ?, finished_at = ?, seen_at = ? WHERE id = ?`,
      ).run(n.status, n.messageId, n.conversationId, n.needsAttention ? 1 : 0, n.summary, n.errorText, n.finishedAt, n.seenAt, id);
      return this.get(id)!;
    },
    list(opts: { agentId?: string; limit?: number } = {}): AgentRun[] {
      return (
        db
          .prepare('SELECT * FROM agent_runs WHERE (? IS NULL OR agent_id = ?) ORDER BY started_at DESC, rowid DESC LIMIT ?')
          .all(opts.agentId ?? null, opts.agentId ?? null, opts.limit ?? 100) as Row[]
      ).map(toRun);
    },
    /** Runs the inbox shows: flagged by the model, or failed, not yet seen. */
    listAttention(): AgentRun[] {
      return (
        db
          .prepare(
            `SELECT * FROM agent_runs WHERE seen_at IS NULL AND (needs_attention = 1 OR status = 'error') AND status NOT IN ('pending', 'running')
             ORDER BY started_at DESC LIMIT 200`,
          )
          .all() as Row[]
      ).map(toRun);
    },
    /** Whether an event already started a run of this agent (the same event never runs twice). */
    hasEventRun(agentId: string, eventKey: string): boolean {
      return !!db.prepare("SELECT 1 FROM agent_runs WHERE agent_id = ? AND json_extract(trigger_json, '$.event.key') = ?").get(agentId, eventKey);
    },
    recoverInterrupted(): number {
      return db
        .prepare("UPDATE agent_runs SET status = 'error', error_text = 'Interrupted (app quit)', finished_at = ? WHERE status IN ('pending', 'running')")
        .run(Date.now()).changes;
    },
  };
  return { agents, agentRuns };
}
