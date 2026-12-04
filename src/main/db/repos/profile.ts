import { joinProfile, splitProfile } from '@shared/profile';
import type { DB } from '../db';

/** The brain's core profile: one row per "## " section, read back as one document. */
export function createProfileRepo(db: DB) {
  const brainProfile = {
    /** The whole profile as Markdown ('' when empty). */
    markdown(): string {
      const rows = db.prepare('SELECT section, content FROM brain_profile ORDER BY position').all() as { section: string; content: string }[];
      return joinProfile(rows);
    },
    updatedAt(): number | null {
      return (db.prepare('SELECT MAX(updated_at) AS t FROM brain_profile').get() as { t: number | null }).t ?? null;
    },
    /** Replaces the profile with this document. */
    set(markdown: string, now = Date.now()): void {
      const sections = splitProfile(markdown);
      db.transaction(() => {
        db.prepare('DELETE FROM brain_profile').run();
        const ins = db.prepare('INSERT INTO brain_profile (section, position, content, updated_at) VALUES (?, ?, ?, ?)');
        sections.forEach((s, i) => ins.run(s.section, i, s.content, now));
      })();
    },
  };
  return { brainProfile };
}
