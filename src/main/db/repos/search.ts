import type { SearchHit } from '@shared/types';
import type { DB } from '../db';
import { str, type Row } from './row';

/**
 * Turns free text into a safe FTS5 MATCH expression: each term quoted, prefix match on
 * the last term. Avoids syntax errors from user input like `foo-bar` or `"`.
 */
export function toFtsQuery(q: string): string | null {
  const terms = q
    .split(/\s+/)
    .map((t) => t.replace(/"/g, '').trim())
    .filter(Boolean);
  if (terms.length === 0) return null;
  return terms.map((t, i) => (i === terms.length - 1 ? `"${t}"*` : `"${t}"`)).join(' ');
}

export function createSearchRepo(db: DB) {
  const search = {
    query(q: string, limit = 50): SearchHit[] {
      const hits: SearchHit[] = [];
      const fts = toFtsQuery(q);
      if (fts) {
        const rows = db
          .prepare(
            `SELECT f.message_id, f.conversation_id, snippet(messages_fts, 0, char(2), char(3), '…', 12) AS snip,
                    m.role, m.created_at, c.title
             FROM messages_fts f
             JOIN messages m ON m.id = f.message_id
             JOIN conversations c ON c.id = f.conversation_id
             WHERE messages_fts MATCH ?
             ORDER BY bm25(messages_fts) LIMIT ?`,
          )
          .all(fts, limit) as Row[];
        for (const r of rows) {
          hits.push({
            kind: 'message',
            conversationId: String(r.conversation_id),
            conversationTitle: String(r.title),
            messageId: String(r.message_id),
            role: String(r.role),
            snippet: String(r.snip),
            createdAt: Number(r.created_at),
          });
        }
      }
      if (fts) {
        const notes = db
          .prepare(
            `SELECT f.note_id, n.title, n.kind, n.updated_at, snippet(brain_notes_fts, 1, char(2), char(3), '…', 12) AS snip,
                    (SELECT r.id FROM pr_reviews r WHERE r.note_id = n.id) AS review_id
             FROM brain_notes_fts f JOIN brain_notes n ON n.id = f.note_id
             WHERE brain_notes_fts MATCH ? ORDER BY bm25(brain_notes_fts) LIMIT ?`,
          )
          .all(fts, limit) as Row[];
        for (const r of notes) {
          hits.push({
            kind: 'note',
            noteId: String(r.note_id),
            reviewId: str(r.review_id),
            conversationId: '',
            conversationTitle: String(r.title),
            messageId: null,
            role: String(r.kind),
            snippet: String(r.snip),
            createdAt: Number(r.updated_at),
          });
        }
      }
      const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
      const titles = db
        .prepare(`SELECT id, title, updated_at FROM conversations WHERE archived = 0 AND title LIKE ? ESCAPE '\\' ORDER BY updated_at DESC LIMIT 20`)
        .all(like) as Row[];
      for (const r of titles) {
        hits.unshift({
          kind: 'conversation',
          conversationId: String(r.id),
          conversationTitle: String(r.title),
          messageId: null,
          role: null,
          snippet: String(r.title),
          createdAt: Number(r.updated_at),
        });
      }
      return hits;
    },
  };
  return { search };
}
