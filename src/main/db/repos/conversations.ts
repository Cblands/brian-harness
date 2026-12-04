import { ulid } from 'ulid';
import type { Conversation, Message, MessageContent, MessageMeta, MessageStatus } from '@shared/types';
import type { DB } from '../db';
import { bool, str, type Row } from './row';

function toConversation(r: Row): Conversation {
  return {
    id: String(r.id),
    title: String(r.title),
    personaId: str(r.persona_id),
    defaultAccountId: str(r.default_account_id),
    defaultProviderId: str(r.default_provider_id),
    defaultModelId: str(r.default_model_id),
    tools: r.tools_json ? (JSON.parse(String(r.tools_json)) as string[]) : [],
    skills: r.skills_json ? (JSON.parse(String(r.skills_json)) as string[]) : [],
    autoContext: r.auto_context === undefined ? true : bool(r.auto_context),
    archived: bool(r.archived),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function toMessage(r: Row): Message {
  return {
    id: String(r.id),
    conversationId: String(r.conversation_id),
    seq: Number(r.seq),
    role: r.role as Message['role'],
    content: JSON.parse(String(r.content_json)) as MessageContent,
    accountId: str(r.account_id),
    modelId: str(r.model_id),
    backendSessionId: str(r.backend_session_id),
    status: r.status as MessageStatus,
    errorText: str(r.error_text),
    meta: JSON.parse(String(r.meta_json)) as MessageMeta,
    createdAt: Number(r.created_at),
  };
}

/** Plain text of a message for FTS: text blocks only (thinking and tool payloads excluded). */
export function messageBodyText(content: MessageContent): string {
  return content.blocks
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}

export function createConversationsRepo(db: DB) {
  const conversations = {
    list(archived = false): Conversation[] {
      return (db.prepare('SELECT * FROM conversations WHERE archived = ? ORDER BY updated_at DESC').all(archived ? 1 : 0) as Row[]).map(toConversation);
    },
    get(id: string): Conversation | null {
      const r = db.prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Row | undefined;
      return r ? toConversation(r) : null;
    },
    create(input: { personaId?: string | null; accountId?: string | null; providerId?: string | null; modelId?: string | null; title?: string }): Conversation {
      const id = ulid();
      const now = Date.now();
      db.prepare(
        `INSERT INTO conversations (id, title, persona_id, default_account_id, default_provider_id, default_model_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        input.title ?? 'New chat',
        input.personaId ?? null,
        input.accountId ?? null,
        input.modelId ? (input.providerId ?? null) : null,
        input.modelId ?? null,
        now,
        now,
      );
      return this.get(id)!;
    },
    update(
      id: string,
      patch: Partial<
        Pick<
          Conversation,
          'title' | 'personaId' | 'defaultAccountId' | 'defaultProviderId' | 'defaultModelId' | 'archived' | 'tools' | 'skills' | 'autoContext'
        >
      >,
    ): Conversation {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown conversation ${id}`);
      const next = { ...cur, ...patch };
      db.prepare(
        `UPDATE conversations SET title = ?, persona_id = ?, default_account_id = ?, default_provider_id = ?, default_model_id = ?,
           archived = ?, tools_json = ?, skills_json = ?, auto_context = ?, updated_at = ? WHERE id = ?`,
      ).run(
        next.title,
        next.personaId,
        next.defaultAccountId,
        next.defaultProviderId,
        next.defaultModelId,
        next.archived ? 1 : 0,
        JSON.stringify(next.tools),
        JSON.stringify(next.skills),
        next.autoContext ? 1 : 0,
        Date.now(),
        id,
      );
      return this.get(id)!;
    },
    touch(id: string): void {
      db.prepare('UPDATE conversations SET updated_at = ? WHERE id = ?').run(Date.now(), id);
    },
    delete(id: string): void {
      db.transaction(() => {
        db.prepare('DELETE FROM messages_fts WHERE conversation_id = ?').run(id);
        db.prepare('DELETE FROM conversations WHERE id = ?').run(id);
      })();
    },
  };

  const messages = {
    list(conversationId: string): Message[] {
      return (db.prepare('SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq').all(conversationId) as Row[]).map(toMessage);
    },
    get(id: string): Message | null {
      const r = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined;
      return r ? toMessage(r) : null;
    },
    /** Inserts with the next seq for the conversation, atomically. */
    append(input: {
      conversationId: string;
      role: Message['role'];
      content: MessageContent;
      status: MessageStatus;
      accountId?: string | null;
      modelId?: string | null;
      meta?: MessageMeta;
    }): Message {
      const id = ulid();
      db.transaction(() => {
        const seq = (db.prepare('SELECT COALESCE(MAX(seq), 0) AS s FROM messages WHERE conversation_id = ?').get(input.conversationId) as { s: number }).s + 1;
        db.prepare(
          `INSERT INTO messages (id, conversation_id, seq, role, content_json, account_id, model_id, status, meta_json, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.conversationId,
          seq,
          input.role,
          JSON.stringify(input.content),
          input.accountId ?? null,
          input.modelId ?? null,
          input.status,
          JSON.stringify(input.meta ?? {}),
          Date.now(),
        );
      })();
      return this.get(id)!;
    },
    update(id: string, patch: Partial<Pick<Message, 'content' | 'accountId' | 'modelId' | 'backendSessionId' | 'status' | 'errorText' | 'meta'>>): Message {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown message ${id}`);
      const next = { ...cur, ...patch };
      db.prepare(
        `UPDATE messages SET content_json = ?, account_id = ?, model_id = ?, backend_session_id = ?, status = ?, error_text = ?, meta_json = ?
         WHERE id = ?`,
      ).run(JSON.stringify(next.content), next.accountId, next.modelId, next.backendSessionId, next.status, next.errorText, JSON.stringify(next.meta), id);
      return this.get(id)!;
    },
    index(message: Message): void {
      const body = messageBodyText(message.content);
      db.transaction(() => {
        db.prepare('DELETE FROM messages_fts WHERE message_id = ?').run(message.id);
        if (body.trim()) {
          db.prepare('INSERT INTO messages_fts (body, message_id, conversation_id) VALUES (?, ?, ?)').run(body, message.id, message.conversationId);
        }
      })();
    },
    /** Marks rows left 'streaming'/'pending' by a crash or quit as aborted. */
    recoverInterrupted(): number {
      return db
        .prepare(`UPDATE messages SET status = 'aborted', error_text = COALESCE(error_text, 'Interrupted (app quit)') WHERE status IN ('pending', 'streaming')`)
        .run().changes;
    },
  };
  return { conversations, messages };
}
