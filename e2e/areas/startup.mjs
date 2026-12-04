import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { check } from '../lib/check.mjs';

/**
 * A proposal that passed its expiry while Brian was closed. Startup expires it, which recounts the
 * inbox and sets the tray title before the window exists; the app must still open.
 */
export async function expiredProposalAtStartup({ outDir, launch }) {
  const prof = join(outDir, 'profile-startup');
  // The first launch only creates the database.
  await (await launch(prof, { wipe: true })).app.close();
  const db = new DatabaseSync(join(prof, 'harness.db'));
  const hourAgo = Date.now() - 3_600_000;
  db.prepare(
    `INSERT INTO action_proposals (id, task_kind, integration, title, action_json, source_kind, status, created_at, expires_at)
     VALUES ('01SMOKEEXPIREDPROPOSAL0000', 'github.close', 'github', 'Close acme/web#3', '{}', 'pr', 'proposed', ?, ?)`,
  ).run(hourAgo - 7 * 86_400_000, hourAgo);
  db.close();
  let h = null;
  try {
    h = await launch(prof);
    const proposal = (await h.invoke('proposals:list', {})).find((p) => p.id === '01SMOKEEXPIREDPROPOSAL0000');
    const inInbox = (await h.invoke('inbox:list')).some((i) => i.proposal?.id === proposal?.id);
    check(
      'startup: a proposal that expired while Brian was closed is marked expired and the app opens',
      proposal?.status === 'expired' && !inInbox && (await h.trayTitle()) === '',
      `status=${proposal?.status} inInbox=${inInbox}`,
    );
  } catch (e) {
    check('startup: a proposal that expired while Brian was closed is marked expired and the app opens', false, String(e.message ?? e).split('\n')[0]);
  } finally {
    await h?.app.close();
  }
}
