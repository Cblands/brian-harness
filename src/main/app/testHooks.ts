import type { Tracker } from '../metrics/metrics';
import type { Core } from './context';
import type { HarnessTray } from './tray';

/** Test builds only (BRIAN_TEST=1): `globalThis.__harnessTest`, read by the end-to-end smoke suite. */
export function installTestHooks(d: { core: Core; tray: HarnessTray; paths: { preload: string; rendererFile: string } }): void {
  const { db, repos, tracker, procs } = d.core;
  const { tray, paths } = d;

  if (process.env.BRIAN_TEST === '1') {
    // Read-only hooks for e2e/smoke.mjs (Playwright evaluates in the main process).
    (globalThis as Record<string, unknown>).__harnessTest = {
      trayTitle: () => tray.title(),
      liveProcesses: () => procs.pids(),
      trackAt: (kind: Parameters<Tracker['track']>[0], at: number) => tracker.track(kind, { at, meta: { test: true } }),
      // Simulates "a new commit was pushed after the review" without pushing to anyone's PR.
      ageReviewHead: (reviewId: string) => db.prepare("UPDATE pr_reviews SET head_sha = 'simulated-old-head' WHERE id = ?").run(reviewId).changes,
      addNote: (title: string, body: string) => repos.brainNotes.create({ kind: 'note', title, body, sourceRef: null }).id,
      eventCount: (kind: string) => (db.prepare('SELECT COUNT(*) AS n FROM app_events WHERE kind = ?').get(kind) as { n: number }).n,
      lastEventMeta: (kind: string) =>
        (
          db.prepare('SELECT meta_json FROM app_events WHERE kind = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(kind) as
            { meta_json: string } | undefined
        )?.meta_json ?? null,
      paths,
    };
  }
}
