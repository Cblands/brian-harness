import type { EventBus } from '../agents/events';
import type { NotificationCenter } from '../inbox/notifications';
import type { Tracker } from '../metrics/metrics';
import type { ConfirmService } from './confirm';
import type { Core } from './context';
import type { Dialogs } from './dialogs';
import type { HarnessTray } from './tray';

/**
 * `globalThis.__harnessTest`, read by the end-to-end smoke suite. The caller installs it in a test run only
 * (a build that is not a release, started with BRIAN_TEST=1), and a release build does not contain this file.
 */
export function installTestHooks(d: {
  core: Core;
  tray: HarnessTray;
  notifier: NotificationCenter;
  bus: EventBus;
  paths: { preload: string; rendererFile: string };
  confirms: ConfirmService;
  dialogs: Dialogs;
}): void {
  const { db, repos, tracker, procs } = d.core;
  const { tray, notifier, bus, paths, confirms, dialogs } = d;

  // Hooks for e2e/smoke.mjs (Playwright evaluates in the main process).
  (globalThis as Record<string, unknown>).__harnessTest = {
    trayTitle: () => tray.title(),
    liveProcesses: () => procs.pids(),
    trackAt: (kind: Parameters<Tracker['track']>[0], at: number) => tracker.track(kind, { at, meta: { test: true } }),
    // Simulates "a new commit was pushed after the review" without pushing to anyone's PR.
    ageReviewHead: (reviewId: string) => db.prepare("UPDATE pr_reviews SET head_sha = 'simulated-old-head' WHERE id = ?").run(reviewId).changes,
    bannersShown: () => notifier.bannersShown,
    addNote: (title: string, body: string) => repos.brainNotes.create({ kind: 'note', title, body, sourceRef: null }).id,
    // Plays a bus event (as if a monitor saw it) for agent smoke checks.
    emitEvent: (e: Parameters<EventBus['emit']>[0]) => bus.emit(e),
    eventCount: (kind: string) => (db.prepare('SELECT COUNT(*) AS n FROM app_events WHERE kind = ?').get(kind) as { n: number }).n,
    lastEventMeta: (kind: string) =>
      (
        db.prepare('SELECT meta_json FROM app_events WHERE kind = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(kind) as
          { meta_json: string } | undefined
      )?.meta_json ?? null,
    // Audit rows for a task kind (the On-call smoke checks an approved ack carries its proposal id).
    audit: (taskKind: string) => repos.audit.recent(200).filter((a) => a.taskKind === taskKind),
    // The questions the main process asked instead of showing a dialog, and the answer the next ones get.
    confirmations: () => confirms.asked,
    answerConfirmations: (yes: boolean) => (confirms.answer.yes = yes),
    // What the next file or folder dialog answers with (no dialog opens in a test run).
    pickNext: (picked: string[]) => dialogs.queue(picked),
    // The tray's own popover window, made without a click on the menu-bar icon.
    openPopover: () => tray.preparePopover(),
    paths,
  };
}
