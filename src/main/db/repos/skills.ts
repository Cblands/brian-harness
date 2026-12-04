import { ulid } from 'ulid';
import type { CustomSkill, SkillFile, SkillSync, SkillSyncStatus } from '@shared/skills';
import type { DB } from '../db';
import { str, type Row } from './row';

function toSync(r: Row): SkillSync {
  return {
    skillId: String(r.skill_id),
    target: String(r.target),
    remoteId: str(r.remote_id),
    version: str(r.version),
    syncedAt: r.synced_at === null || r.synced_at === undefined ? null : Number(r.synced_at),
    status: r.status as SkillSyncStatus,
    error: str(r.error),
  };
}

export function createSkillsRepo(db: DB) {
  const syncsOf = (skillId: string) => (db.prepare('SELECT * FROM skill_syncs WHERE skill_id = ? ORDER BY target').all(skillId) as Row[]).map(toSync);
  const toSkill = (r: Row): CustomSkill => ({
    id: String(r.id),
    name: String(r.name),
    description: String(r.description),
    body: String(r.body_md),
    files: JSON.parse(String(r.files_json)) as SkillFile[],
    enabled: r.enabled === 1,
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
    syncs: syncsOf(String(r.id)),
  });
  const skills = {
    list(): CustomSkill[] {
      return (db.prepare('SELECT * FROM skills ORDER BY name').all() as Row[]).map(toSkill);
    },
    get(id: string): CustomSkill | null {
      const r = db.prepare('SELECT * FROM skills WHERE id = ?').get(id) as Row | undefined;
      return r ? toSkill(r) : null;
    },
    byName(name: string): CustomSkill | null {
      const r = db.prepare('SELECT * FROM skills WHERE name = ?').get(name) as Row | undefined;
      return r ? toSkill(r) : null;
    },
    create(s: Pick<CustomSkill, 'name' | 'description' | 'body' | 'files'>): CustomSkill {
      const id = ulid();
      const now = Date.now();
      db.prepare('INSERT INTO skills (id, name, description, body_md, files_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
        id,
        s.name,
        s.description,
        s.body,
        JSON.stringify(s.files),
        now,
        now,
      );
      return this.get(id)!;
    },
    update(id: string, patch: Partial<Pick<CustomSkill, 'name' | 'description' | 'body' | 'files' | 'enabled'>>): CustomSkill {
      const cur = this.get(id);
      if (!cur) throw new Error('Unknown skill');
      const n = { ...cur, ...patch };
      db.prepare('UPDATE skills SET name = ?, description = ?, body_md = ?, files_json = ?, enabled = ?, updated_at = ? WHERE id = ?').run(
        n.name,
        n.description,
        n.body,
        JSON.stringify(n.files),
        n.enabled ? 1 : 0,
        Date.now(),
        id,
      );
      return this.get(id)!;
    },
    delete(id: string): void {
      db.prepare('DELETE FROM skills WHERE id = ?').run(id);
    },
    setSync(s: SkillSync): void {
      db.prepare(
        `INSERT INTO skill_syncs (skill_id, target, remote_id, version, synced_at, status, error) VALUES (?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (skill_id, target) DO UPDATE SET remote_id = excluded.remote_id, version = excluded.version, synced_at = excluded.synced_at,
           status = excluded.status, error = excluded.error`,
      ).run(s.skillId, s.target, s.remoteId, s.version, s.syncedAt, s.status, s.error);
    },
    removeSync(skillId: string, target: string): void {
      db.prepare('DELETE FROM skill_syncs WHERE skill_id = ? AND target = ?').run(skillId, target);
    },
  };
  return { skills };
}
