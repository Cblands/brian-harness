import { ulid } from 'ulid';
import type { BrainNote } from '@shared/types';
import type { DB } from '../db';
import { str, type Row } from './row';
import { redactSecrets } from '@shared/redact';
import { redactNote } from '../../brain/text';
import { toFtsQuery } from './search';

function toBrainNote(r: Row): BrainNote {
  return {
    id: String(r.id),
    kind: String(r.kind),
    title: String(r.title),
    body: String(r.body),
    sourceRef: str(r.source_ref),
    scope: str(r.scope),
    writtenBy: r.written_by === 'user' ? 'user' : 'model',
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

/**
 * What a model writes into a note came from pull requests, alerts and logs, and a key quoted there
 * would otherwise get a second home in the notes table and its search index. A note the user typed
 * is stored as typed; it is redacted when it is sent on (auto-context, brain_get, embeddings).
 */
function clean<T extends { kind: string; title: string; body: string }>(n: T, writtenBy: 'user' | 'model'): T {
  if (writtenBy === 'user') return n;
  return { ...n, title: redactSecrets(n.title, { code: true }), body: redactNote(n.kind, n.body) };
}

export function createBrainNotesRepo(db: DB) {
  /** Called after a note is created, edited or deleted (embed-on-write, digests). */
  const noteListeners: ((id: string, change: 'created' | 'updated' | 'deleted') => void)[] = [];
  const noteChanged = (id: string, change: 'created' | 'updated' | 'deleted') => {
    for (const f of noteListeners) {
      try {
        f(id, change);
      } catch {
        // A listener must never break the write.
      }
    }
  };
  const brainNotes = {
    onChange(f: (id: string, change: 'created' | 'updated' | 'deleted') => void): () => void {
      noteListeners.push(f);
      return () => noteListeners.splice(noteListeners.indexOf(f), 1);
    },
    /** Full-text search over notes (title and body), best first. */
    search(q: string, limit = 10): (Pick<BrainNote, 'id' | 'kind' | 'title' | 'sourceRef' | 'updatedAt'> & { snippet: string })[] {
      const fts = toFtsQuery(q);
      if (!fts) return [];
      return this.ftsMatch(fts, { limit });
    },
    /** Raw FTS5 match (an already-built query), optionally limited to kinds; best first. */
    ftsMatch(
      fts: string,
      opts: { limit: number; kinds?: readonly string[] },
    ): (Pick<BrainNote, 'id' | 'kind' | 'title' | 'sourceRef' | 'updatedAt'> & { snippet: string })[] {
      const kinds = opts.kinds?.length ? opts.kinds : null;
      try {
        return (
          db
            .prepare(
              `SELECT n.id, n.kind, n.title, n.source_ref, n.updated_at, snippet(brain_notes_fts, 1, '', '', '…', 24) AS snip
               FROM brain_notes_fts f JOIN brain_notes n ON n.id = f.note_id WHERE brain_notes_fts MATCH ?
               ${kinds ? `AND n.kind IN (${kinds.map(() => '?').join(', ')})` : ''} ORDER BY bm25(brain_notes_fts) LIMIT ?`,
            )
            .all(fts, ...(kinds ?? []), opts.limit) as Row[]
        ).map((r) => ({
          id: String(r.id),
          kind: String(r.kind),
          title: String(r.title),
          sourceRef: str(r.source_ref),
          updatedAt: Number(r.updated_at),
          snippet: String(r.snip),
        }));
      } catch {
        // A query FTS5 can't parse matches nothing rather than failing the search.
        return [];
      }
    },
    /** `writtenBy` is 'model' unless the caller is the user's own save: an unmarked note must not pass for a reviewed one. */
    create(input: { kind: string; title: string; body: string; sourceRef: string | null; scope?: string | null; writtenBy?: 'user' | 'model' }): BrainNote {
      const id = ulid();
      const now = Date.now();
      const n = clean(input, input.writtenBy ?? 'model');
      db.transaction(() => {
        db.prepare(
          'INSERT INTO brain_notes (id, kind, title, body, source_ref, scope, written_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        ).run(id, n.kind, n.title, n.body, n.sourceRef, n.scope ?? null, n.writtenBy ?? 'model', now, now);
        db.prepare('INSERT INTO brain_notes_fts (title, body, note_id, kind) VALUES (?, ?, ?, ?)').run(n.title, n.body, id, n.kind);
      })();
      noteChanged(id, 'created');
      return this.get(id)!;
    },
    update(id: string, patch: Partial<Pick<BrainNote, 'kind' | 'title' | 'body' | 'sourceRef' | 'writtenBy'>>): BrainNote {
      const cur = this.get(id);
      if (!cur) throw new Error(`No brain note ${id}`);
      // A changed body is a model's unless the caller says it is the user's save: the mark follows the text.
      const writtenBy = patch.writtenBy ?? (patch.body !== undefined && patch.body !== cur.body ? 'model' : cur.writtenBy);
      const n = clean({ ...cur, ...patch, writtenBy }, writtenBy);
      // Strictly later than before, so "embedded at this version" checks see the edit.
      const now = Math.max(Date.now(), cur.updatedAt + 1);
      db.transaction(() => {
        db.prepare('UPDATE brain_notes SET kind = ?, title = ?, body = ?, source_ref = ?, written_by = ?, updated_at = ? WHERE id = ?').run(
          n.kind,
          n.title,
          n.body,
          n.sourceRef,
          n.writtenBy,
          now,
          id,
        );
        db.prepare('DELETE FROM brain_notes_fts WHERE note_id = ?').run(id);
        db.prepare('INSERT INTO brain_notes_fts (title, body, note_id, kind) VALUES (?, ?, ?, ?)').run(n.title, n.body, id, n.kind);
      })();
      noteChanged(id, 'updated');
      return this.get(id)!;
    },
    delete(id: string): void {
      // Listeners hear of a delete first, while the note's embedding rows still say what to remove.
      noteChanged(id, 'deleted');
      db.transaction(() => {
        db.prepare('DELETE FROM brain_notes_fts WHERE note_id = ?').run(id);
        db.prepare('DELETE FROM brain_notes WHERE id = ?').run(id);
      })();
    },
    /** Newest first. */
    listByKind(kind: string, limit = 50): BrainNote[] {
      return (db.prepare('SELECT id FROM brain_notes WHERE kind = ? ORDER BY updated_at DESC, id DESC LIMIT ?').all(kind, limit) as Row[]).map((r) =>
        this.get(String(r.id))!,
      );
    },
    /** One kind's notes in a scope, newest first. */
    listByScope(kind: string, scope: string, limit = 50): BrainNote[] {
      return (
        db.prepare('SELECT * FROM brain_notes WHERE kind = ? AND scope = ? ORDER BY updated_at DESC, id DESC LIMIT ?').all(kind, scope, limit) as Row[]
      ).map(toBrainNote);
    },
    /** Scopes that have at least `min` notes of a kind. */
    scopesWith(kind: string, min: number): { scope: string; n: number }[] {
      return (
        db
          .prepare('SELECT scope, COUNT(*) AS n FROM brain_notes WHERE kind = ? AND scope IS NOT NULL GROUP BY scope HAVING n >= ? ORDER BY n DESC')
          .all(kind, min) as Row[]
      ).map((r) => ({
        scope: String(r.scope),
        n: Number(r.n),
      }));
    },
    /** Newest first, optionally one kind; bodies cut to `bodyChars` for lists. */
    list(opts: { kind?: string | null; limit: number; offset?: number; bodyChars?: number }): BrainNote[] {
      const rows = db
        .prepare(`SELECT * FROM brain_notes ${opts.kind ? 'WHERE kind = ?' : ''} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?`)
        .all(...(opts.kind ? [opts.kind] : []), opts.limit, opts.offset ?? 0) as Row[];
      return rows.map((r) => {
        const n = toBrainNote(r);
        return opts.bodyChars !== undefined && n.body.length > opts.bodyChars ? { ...n, body: `${n.body.slice(0, opts.bodyChars)}…` } : n;
      });
    },
    countsByKind(): Record<string, number> {
      return Object.fromEntries(
        (db.prepare('SELECT kind, COUNT(*) AS n FROM brain_notes GROUP BY kind').all() as Row[]).map((r) => [String(r.kind), Number(r.n)]),
      );
    },
    get(id: string): BrainNote | null {
      const r = db.prepare('SELECT * FROM brain_notes WHERE id = ?').get(id) as Row | undefined;
      return r ? toBrainNote(r) : null;
    },
    /** Several notes by id, in the order given (missing ones skipped). */
    getMany(ids: string[]): BrainNote[] {
      return ids.map((id) => this.get(id)).filter((n): n is BrainNote => !!n);
    },
  };
  return { brainNotes };
}
