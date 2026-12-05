import { describe, expect, it } from 'vitest';
import type { openDatabase } from '../src/main/db/db';
import { clearData } from '../src/main/setup/clears';
import { testDb } from './helpers/db';

const n = (db: ReturnType<typeof openDatabase>, table: string, where = '') =>
  (db.prepare(`SELECT COUNT(*) AS n FROM ${table}${where ? ` WHERE ${where}` : ''}`).get() as { n: number }).n;

/** One of everything the clears touch, plus things none of them may touch. */
function seeded() {
  const { db, repos } = testDb();
  const acct = repos.accounts.create({ provider: 'anthropic', kind: 'api', label: 'Key', config: {} });
  repos.secrets.set(acct.id, Buffer.from('cipher'));
  repos.adminSecrets.set(acct.id, Buffer.from('admin'));
  repos.mcpSecrets.set('oncall:rootly', Buffer.from('rootly'));
  repos.mcpSecrets.set('mcp:srv:token', Buffer.from('tok'));
  const note = repos.brainNotes.create({ kind: 'note', title: 'Kafka lag', body: 'runbook text', sourceRef: null });
  repos.brainNotes.create({ kind: 'review', title: 'Review of PR 1', body: 'looks fine', sourceRef: null });
  db.prepare(
    "INSERT INTO brain_digests (scope, label, content, source_version, tokens, note_id, updated_at) VALUES ('repo:a/b', 'a/b', 'digest', 1, 3, ?, 1)",
  ).run(note.id);
  db.prepare("INSERT INTO brain_profile_suggestions (id, section, text, created_at) VALUES ('s1', 'Teams', 'Payments', 1)").run();
  repos.brainProfile.set('## Who I am\nAn engineer.\n');
  const conv = repos.conversations.create({});
  const msg = repos.messages.append({
    conversationId: conv.id,
    role: 'user',
    content: { blocks: [{ type: 'text', text: 'hello searchable' }] },
    status: 'complete',
  });
  repos.messages.index(msg);
  repos.usage.insert({
    messageId: msg.id,
    accountId: acct.id,
    modelId: 'm',
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    costUsd: 0.5,
    costSource: 'computed',
  });
  repos.settings.set('oncall_conversation:alert1', conv.id);
  db.prepare("INSERT INTO app_events (id, kind, meta_json, created_at) VALUES ('e1', 'chat_turn', '{}', 1)").run();
  repos.audit.record({ actor: 'user', taskKind: 'github.merge', integration: 'github', action: {}, result: 'ok' });
  repos.settings.set('theme', 'dark');
  return { db, repos, acct, conv };
}

describe('lighter clears', () => {
  it('Forget all credentials: secrets, admin keys, MCP and on-call keys go; accounts and everything else stay', () => {
    const { db, repos, acct } = seeded();
    // A server that was signed in to: the registered client and the endpoints it named are kept next to its row.
    const server = repos.mcpServers.create({ name: 'eng', transport: 'http', command: null, args: [], env: [], url: 'https://mcp.example.com/mcp' });
    repos.mcpServers.update(server.id, { auth: { origin: 'https://mcp.example.com', client: { client_id: 'c1' }, redirectPort: 51234 } });
    const r = clearData(db, repos, 'credentials');
    expect(r.counts).toEqual({ secrets: 1, admin_secrets: 1, mcp_secrets: 2, mcp_sign_ins: 1 });
    expect([n(db, 'secrets'), n(db, 'admin_secrets'), n(db, 'mcp_secrets')]).toEqual([0, 0, 0]);
    expect(repos.mcpServers.get(server.id)).toMatchObject({ name: 'eng', auth: null });
    expect(repos.accounts.get(acct.id)).not.toBeNull();
    expect([n(db, 'brain_notes'), n(db, 'conversations'), n(db, 'app_events')]).toEqual([2, 1, 1]);
    expect(repos.audit.recent(10).map((a) => a.taskKind)).toContain('brian.clear_credentials');
  });

  it('Clear the brain: notes, embeddings, digests and suggestions go; the profile text and chats stay; FTS is empty', () => {
    const { db, repos } = seeded();
    clearData(db, repos, 'brain');
    expect([n(db, 'brain_notes'), n(db, 'brain_digests'), n(db, 'brain_profile_suggestions'), n(db, 'brain_notes_fts')]).toEqual([0, 0, 0, 0]);
    expect(repos.brainNotes.search('kafka')).toEqual([]);
    expect(repos.brainProfile.markdown()).toContain('An engineer.');
    expect([n(db, 'conversations'), n(db, 'secrets'), n(db, 'app_events')]).toEqual([1, 1, 1]);
    expect(repos.audit.recent(10).find((a) => a.taskKind === 'brian.clear_brain')).toMatchObject({ actor: 'user', integration: 'brian' });
  });

  it('Clear chat history: conversations, messages and their links go; usage events stay', () => {
    const { db, repos, conv } = seeded();
    const r = clearData(db, repos, 'chats');
    expect(r.counts).toMatchObject({ conversations: 1, messages: 1 });
    expect([n(db, 'conversations'), n(db, 'messages'), n(db, 'messages_fts')]).toEqual([0, 0, 0]);
    expect(repos.conversations.get(conv.id)).toBeNull();
    expect(repos.search.query('searchable')).toEqual([]);
    expect(n(db, 'usage_events')).toBe(1);
    expect(n(db, 'usage_events', 'message_id IS NULL')).toBe(1);
    expect(repos.settings.get('oncall_conversation:alert1')).toBeNull();
    expect([n(db, 'brain_notes'), n(db, 'secrets')]).toEqual([2, 1]);
    expect(repos.settings.get('theme')).toBe('dark');
  });

  it('Clear metrics and audit log: both emptied, then one audit row records the clear', () => {
    const { db, repos } = seeded();
    clearData(db, repos, 'metrics');
    expect(n(db, 'app_events')).toBe(0);
    expect(repos.audit.recent(10).map((a) => a.taskKind)).toEqual(['brian.clear_metrics']);
    expect([n(db, 'brain_notes'), n(db, 'conversations'), n(db, 'secrets'), n(db, 'usage_events')]).toEqual([2, 1, 1, 1]);
  });
});
