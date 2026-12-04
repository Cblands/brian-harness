import { ulid } from 'ulid';
import type { BrainNote } from '@shared/types';
import type { DB } from '../db';
import { str, type Row } from './row';
import { toFtsQuery } from './search';

function toBrainNote(r: Row): BrainNote {
  return {
    id: String(r.id),
    kind: String(r.kind),
    title: String(r.title),
    body: String(r.body),
    sourceRef: str(r.source_ref),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function createBrainNotesRepo(db: DB) {
  const brainNotes = {
    /** Full-text search over notes (title and body), best first. */
    search(q: string, limit = 10): (Pick<BrainNote, 'id' | 'kind' | 'title' | 'sourceRef' | 'updatedAt'> & { snippet: string })[] {
      const fts = toFtsQuery(q);
      if (!fts) return [];
      return (
        db
          .prepare(
            `SELECT n.id, n.kind, n.title, n.source_ref, n.updated_at, snippet(brain_notes_fts, 1, '', '', '…', 24) AS snip
             FROM brain_notes_fts f JOIN brain_notes n ON n.id = f.note_id WHERE brain_notes_fts MATCH ? ORDER BY bm25(brain_notes_fts) LIMIT ?`,
          )
          .all(fts, limit) as Row[]
      ).map((r) => ({
        id: String(r.id),
        kind: String(r.kind),
        title: String(r.title),
        sourceRef: str(r.source_ref),
        updatedAt: Number(r.updated_at),
        snippet: String(r.snip),
      }));
    },
    create(n: { kind: string; title: string; body: string; sourceRef: string | null }): BrainNote {
      const id = ulid();
      const now = Date.now();
      db.transaction(() => {
        db.prepare('INSERT INTO brain_notes (id, kind, title, body, source_ref, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          id,
          n.kind,
          n.title,
          n.body,
          n.sourceRef,
          now,
          now,
        );
        db.prepare('INSERT INTO brain_notes_fts (title, body, note_id, kind) VALUES (?, ?, ?, ?)').run(n.title, n.body, id, n.kind);
      })();
      return this.get(id)!;
    },
    get(id: string): BrainNote | null {
      const r = db.prepare('SELECT * FROM brain_notes WHERE id = ?').get(id) as Row | undefined;
      return r ? toBrainNote(r) : null;
    },
  };
  return { brainNotes };
}
