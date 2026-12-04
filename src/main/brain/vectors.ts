import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DB } from '../db/db';

export interface VecStatus {
  available: boolean;
  version: string | null;
  error: string | null;
}

/**
 * Where the sqlite-vec loadable extension lives (`sqlite-vec-<os>-<arch>/vec0.<ext>`, installed
 * by the sqlite-vec package). `appPath` is the app's root: the project in dev, `…/app.asar` when
 * packaged, where the library is unpacked next to it (dlopen can't read inside an asar).
 */
export function vecExtensionPath(appPath: string, platform: string = process.platform, arch: string = process.arch): string {
  const os = platform === 'win32' ? 'windows' : platform;
  const ext = platform === 'win32' ? 'dll' : platform === 'darwin' ? 'dylib' : 'so';
  return join(appPath.replace(/app\.asar$/, 'app.asar.unpacked'), 'node_modules', `sqlite-vec-${os}-${arch}`, `vec0.${ext}`);
}

/**
 * The extension for this app: next to the app path, or in a parent folder's node_modules (dev
 * runs launched on out/main have the project two levels up). The first candidate when none exists.
 */
export function findVecExtension(appPath: string): string {
  const candidates: string[] = [];
  let dir = appPath;
  for (let i = 0; i < 4; i++) {
    candidates.push(vecExtensionPath(dir));
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return candidates.find((p) => existsSync(p)) ?? candidates[0]!;
}

/** Loads sqlite-vec into this connection. Never throws: without it the brain is full-text only. */
export function loadVecExtension(db: DB, path: string): VecStatus {
  if (!existsSync(path)) return { available: false, version: null, error: `sqlite-vec is not installed for this Mac (${path} is missing)` };
  try {
    db.loadExtension(path);
    const v = (db.prepare('SELECT vec_version() AS v').get() as { v: string }).v;
    return { available: true, version: v, error: null };
  } catch (e) {
    return { available: false, version: null, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface VectorHit {
  noteId: string;
  chunk: number;
  /** Cosine distance (0 = same direction); similarity = 1 - distance. */
  distance: number;
}

/**
 * Note-chunk vectors: one vec0 table per dimension (`brain_vec_<dim>`, cosine) keyed
 * by `<note id>:<chunk>`, with `brain_embeddings` recording which model and note version each
 * chunk came from. Only note bodies (and titles) are ever stored here.
 */
export class VectorIndex {
  private readonly made = new Set<number>();

  constructor(private readonly db: DB) {}

  private table(dim: number): string {
    if (!Number.isInteger(dim) || dim <= 0 || dim > 8192) throw new Error(`Bad embedding dimension ${dim}`);
    if (!this.made.has(dim)) {
      this.db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS brain_vec_${dim} USING vec0(chunk_id TEXT PRIMARY KEY, embedding float[${dim}] distance_metric=cosine)`);
      this.made.add(dim);
    }
    return `brain_vec_${dim}`;
  }

  /** Replaces a note's vectors with these chunks. */
  put(noteId: string, noteUpdatedAt: number, model: string, chunks: Float32Array[]): void {
    if (!chunks.length) return;
    const dim = chunks[0]!.length;
    const t = this.table(dim);
    this.db.transaction(() => {
      this.removeIn(noteId);
      const ins = this.db.prepare(`INSERT INTO ${t} (chunk_id, embedding) VALUES (?, ?)`);
      const rec = this.db.prepare(
        'INSERT INTO brain_embeddings (chunk_id, note_id, chunk, model, dim, note_updated_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      chunks.forEach((v, i) => {
        ins.run(`${noteId}:${i}`, v);
        rec.run(`${noteId}:${i}`, noteId, i, model, dim, noteUpdatedAt, Date.now());
      });
    })();
  }

  remove(noteId: string): void {
    this.db.transaction(() => this.removeIn(noteId))();
  }

  private removeIn(noteId: string): void {
    const rows = this.db.prepare('SELECT chunk_id, dim FROM brain_embeddings WHERE note_id = ?').all(noteId) as { chunk_id: string; dim: number }[];
    for (const r of rows) this.db.prepare(`DELETE FROM ${this.table(r.dim)} WHERE chunk_id = ?`).run(r.chunk_id);
    this.db.prepare('DELETE FROM brain_embeddings WHERE note_id = ?').run(noteId);
  }

  /** Nearest chunks, best chunk per note, nearest first. */
  knn(query: Float32Array, k: number, model: string): VectorHit[] {
    const t = this.table(query.length);
    const rows = this.db
      .prepare(`SELECT chunk_id, distance FROM ${t} WHERE embedding MATCH ? AND k = ? ORDER BY distance`)
      .all(query, Math.min(4096, k * 4)) as { chunk_id: string; distance: number }[];
    const fromModel = new Set(
      (this.db.prepare('SELECT chunk_id FROM brain_embeddings WHERE model = ? AND dim = ?').all(model, query.length) as { chunk_id: string }[]).map(
        (r) => r.chunk_id,
      ),
    );
    const best = new Map<string, VectorHit>();
    for (const r of rows) {
      if (!fromModel.has(r.chunk_id)) continue;
      const cut = r.chunk_id.lastIndexOf(':');
      const noteId = r.chunk_id.slice(0, cut);
      if (!best.has(noteId)) best.set(noteId, { noteId, chunk: Number(r.chunk_id.slice(cut + 1)), distance: r.distance });
    }
    return [...best.values()].slice(0, k);
  }

  /** Notes with no vectors for this model at their current version, newest first. */
  stale(model: string, limit: number): string[] {
    return (
      this.db
        .prepare(
          `SELECT n.id FROM brain_notes n WHERE NOT EXISTS
             (SELECT 1 FROM brain_embeddings e WHERE e.note_id = n.id AND e.model = ? AND e.note_updated_at = n.updated_at)
           ORDER BY n.updated_at DESC LIMIT ?`,
        )
        .all(model, limit) as { id: string }[]
    ).map((r) => r.id);
  }

  counts(model: string): { notes: number; embedded: number; chunks: number } {
    const notes = (this.db.prepare('SELECT COUNT(*) AS n FROM brain_notes').get() as { n: number }).n;
    const e = this.db
      .prepare(
        `SELECT COUNT(DISTINCT e.note_id) AS notes, COUNT(*) AS chunks FROM brain_embeddings e JOIN brain_notes n ON n.id = e.note_id
         WHERE e.model = ? AND e.note_updated_at = n.updated_at`,
      )
      .get(model) as { notes: number; chunks: number };
    return { notes, embedded: e.notes, chunks: e.chunks };
  }
}
