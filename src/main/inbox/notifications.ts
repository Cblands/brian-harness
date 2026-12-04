import { Notification } from 'electron';
import { tierFor } from '@shared/inboxTiers';
import { DEFAULT_QUIET_HOURS, isQuiet, type QuietHours } from '@shared/quietHours';
import type { NavTarget } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { Notifier } from '../chat/orchestrator';
import { readGitHubSettings } from '../github/monitor';
import { readJsonSetting } from '../lib/jsonSetting';

export interface NotificationHooks {
  /** A new row was stored (recount inbox). */
  onCreated(n: { id: string; sourceKind: string; sourceId: string | null; title: string; body: string }): void;
  /** Rows changed in place (recount inbox). */
  onChanged?(): void;
  /** The native banner was clicked. */
  onClick(target: NavTarget | null): void;
}

export function readQuietHours(repos: Pick<Repos, 'settings'>): QuietHours {
  return { ...DEFAULT_QUIET_HOURS, ...readJsonSetting<Partial<QuietHours>>(repos.settings, 'inbox_quiet_hours', {}) };
}

/**
 * Persists notifications (idempotent via dedupe key). The tier comes from the caller or from
 * Settings › GitHub for inbox kinds; "off" stores nothing. Muted PRs (the PR, its repo or its
 * author) only ever reach Activity. Only attention items get a banner, and never in quiet hours.
 */
export class NotificationCenter implements Notifier {
  /** Banners shown (smoke tests read it). */
  bannersShown = 0;

  constructor(
    private readonly repos: Repos,
    private readonly hooks: NotificationHooks,
    private readonly now: () => number = Date.now,
  ) {}

  notify(n: Parameters<Notifier['notify']>[0]): boolean {
    let tier = n.tier ?? tierFor(readGitHubSettings(this.repos).inboxTiers, n.sourceKind);
    if (tier === 'off') return false;
    if (tier === 'attention' && this.muted(n)) tier = 'activity';
    const row = this.repos.notifications.create({ ...n, tier });
    if (!row) return false;
    this.hooks.onCreated({ id: row.id, sourceKind: row.sourceKind, sourceId: row.sourceId, title: row.title, body: row.body });
    // Activity and low-priority items (e.g. a PR merged) go to the inbox quietly.
    if (row.tier === 'attention' && row.priority !== 'low' && !isQuiet(readQuietHours(this.repos), new Date(this.now())))
      this.banner(row.title, row.body, row.target);
    return true;
  }

  private muted(n: Parameters<Notifier['notify']>[0]): boolean {
    const prId = n.target?.view === 'prs' ? n.target.prId : null;
    if (!prId) return false;
    const pr = this.repos.prs.get(prId);
    return this.repos.mutes.matches({ prId, repo: pr?.repo ?? prId.split('#')[0]!, author: pr?.authorLogin ?? null }, this.now());
  }

  /** A banner without a stored row (alert rows live in their own table). Quiet hours apply unless bypassed. */
  bannerNow(n: { title: string; body: string; target: NavTarget | null; bypassQuiet?: boolean }): void {
    if (!n.bypassQuiet && isQuiet(readQuietHours(this.repos), new Date(this.now()))) return;
    this.banner(n.title, n.body, n.target);
  }

  private banner(title: string, body: string, target: NavTarget | null): void {
    this.bannersShown++;
    if (!Notification.isSupported()) return;
    const banner = new Notification({ title, body, silent: false });
    banner.on('click', () => this.hooks.onClick(target));
    banner.show();
  }

  changed(): void {
    this.hooks.onChanged?.();
  }
}
