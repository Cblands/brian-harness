import type { Persona } from '@shared/types';
import type { DB } from '../db';
import type { Row } from './row';

function toPersona(r: Row): Persona {
  return {
    id: String(r.id),
    name: String(r.name),
    systemPrompt: String(r.system_prompt),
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
  };
  return { personas };
}
