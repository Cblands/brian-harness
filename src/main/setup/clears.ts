import type { ClearKind, ClearResult } from '@shared/reset';
import type { DB } from '../db/db';
import type { Repos } from '../db/repos/index';

const count = (db: DB, table: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

/** sqlite-vec tables (vec0) holding note vectors; empty when the extension never loaded. */
function vecTables(db: DB): string[] {
  return (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql LIKE 'CREATE VIRTUAL TABLE%vec0%'").all() as { name: string }[]).map(
    (r) => r.name,
  );
}

/**
 * Lighter clears (Settings › General › Danger zone). Each removes only what
 * its list says, in one transaction, empties the full-text index it affects, and writes an audit
 * row (`brian.clear_<what>`). The full reset is separate (reset.ts).
 */
export function clearData(db: DB, repos: Pick<Repos, 'audit'>, what: ClearKind): ClearResult {
  const counts: Record<string, number> = {};
  const del = (table: string, where = '') => {
    counts[table] = db.prepare(`DELETE FROM ${table}${where ? ` WHERE ${where}` : ''}`).run().changes;
  };
  db.transaction(() => {
    if (what === 'credentials') {
      // API keys, admin keys, MCP tokens and secret env values, on-call and New Relic keys. Accounts stay.
      del('secrets');
      del('admin_secrets');
      del('mcp_secrets');
      // What a sign-in left with each MCP server (the registered client, the endpoints it named) goes with its tokens.
      counts.mcp_sign_ins = db.prepare('UPDATE mcp_servers SET auth_json = NULL WHERE auth_json IS NOT NULL').run().changes;
    } else if (what === 'brain') {
      // Notes (every kind), their vectors, digests and profile suggestions. The profile text stays.
      for (const t of vecTables(db)) {
        try {
          counts[t] = db.prepare(`DELETE FROM ${t}`).run().changes;
        } catch {
          /* the extension isn't loaded: the rows go with the next backfill's bookkeeping */
        }
      }
      db.prepare('UPDATE pipeline_stage_runs SET note_id = NULL WHERE note_id IS NOT NULL').run();
      db.prepare('UPDATE alert_fixes SET note_id = NULL WHERE note_id IS NOT NULL').run();
      del('brain_digests');
      del('brain_profile_suggestions');
      del('brain_embeddings');
      del('brain_notes'); // reviews, investigations and fix plans keep their rows, without the document
      db.prepare('DELETE FROM brain_notes_fts').run();
    } else if (what === 'chats') {
      // Conversations and messages (agent, discussion and on-call chats too). Usage events stay; links to them go null.
      db.prepare('UPDATE agent_runs SET conversation_id = NULL, message_id = NULL').run();
      db.prepare("DELETE FROM settings WHERE key LIKE 'oncall_conversation:%'").run();
      counts.messages = count(db, 'messages');
      del('conversations');
      db.prepare('DELETE FROM messages_fts').run();
    } else {
      del('app_events');
      del('audit_log');
    }
    repos.audit.record({ actor: 'user', taskKind: `brian.clear_${what}`, integration: 'brian', action: { what, counts }, result: 'ok' });
  })();
  // Re-index: merge the emptied FTS segments.
  if (what === 'brain') db.prepare("INSERT INTO brain_notes_fts(brain_notes_fts) VALUES ('optimize')").run();
  if (what === 'chats') db.prepare("INSERT INTO messages_fts(messages_fts) VALUES ('optimize')").run();
  return { what, counts };
}
