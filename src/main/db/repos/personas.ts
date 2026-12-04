import { ulid } from 'ulid';
import type { Persona } from '@shared/types';
import type { DB } from '../db';
import { str, type Row } from './row';

function toPersona(r: Row): Persona {
  return {
    id: String(r.id),
    name: String(r.name),
    systemPrompt: String(r.system_prompt),
    builtinKey: str(r.builtin_key),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

export function createPersonasRepo(db: DB) {
  const personas = {
    list(): Persona[] {
      return (db.prepare('SELECT * FROM personas ORDER BY name').all() as Row[]).map(toPersona);
    },
    get(id: string): Persona | null {
      const r = db.prepare('SELECT * FROM personas WHERE id = ?').get(id) as Row | undefined;
      return r ? toPersona(r) : null;
    },
    create(name: string, systemPrompt: string): Persona {
      const id = ulid();
      const now = Date.now();
      db.prepare('INSERT INTO personas (id, name, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?)').run(id, name, systemPrompt, now, now);
      return this.get(id)!;
    },
    update(id: string, patch: Partial<Pick<Persona, 'name' | 'systemPrompt'>>): Persona {
      const cur = this.get(id);
      if (!cur) throw new Error(`Unknown persona ${id}`);
      const next = { ...cur, ...patch };
      db.prepare('UPDATE personas SET name = ?, system_prompt = ?, updated_at = ? WHERE id = ?').run(next.name, next.systemPrompt, Date.now(), id);
      return this.get(id)!;
    },
    delete(id: string): void {
      const p = this.get(id);
      if (p?.builtinKey) throw new Error(`${p.name} is built in; you can edit it but not delete it`);
      db.prepare('DELETE FROM personas WHERE id = ?').run(id);
    },
    byBuiltinKey(key: string): Persona | null {
      const r = db.prepare('SELECT * FROM personas WHERE builtin_key = ?').get(key) as Row | undefined;
      return r ? toPersona(r) : null;
    },
    upsert(p: Pick<Persona, 'id' | 'name' | 'systemPrompt'>): void {
      const now = Date.now();
      db.prepare(
        `INSERT INTO personas (id, name, system_prompt, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, system_prompt = excluded.system_prompt, updated_at = excluded.updated_at`,
      ).run(p.id, p.name, p.systemPrompt, now, now);
    },
  };
  return { personas };
}
