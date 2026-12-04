import type { DB } from '../db';

export function createSettingsRepo(db: DB) {
  const settings = {
    get(key: string): string | null {
      const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
      return r?.value ?? null;
    },
  };
  return { settings };
}
