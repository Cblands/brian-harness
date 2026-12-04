import type { Orchestrator } from '../chat/orchestrator';
import type { GhClient } from '../github/client';
import { GitHubPrMonitor, readGitHubSettings } from '../github/monitor';
import { PrReviewer } from '../github/reviews';
import type { NotificationCenter } from '../inbox/notifications';
import type { MonitorScheduler } from '../platform/monitors';
import type { Core } from './context';

/** The PR monitor behind the PRs tab. */
function wirePrMonitor(d: { core: Core; gh: GhClient; notifier: NotificationCenter }) {
  const { repos, tracker, changed } = d.core;
  const { gh, notifier } = d;

  const github = new GitHubPrMonitor({
    repos,
    gh,
    notifySetup: (detail) =>
      notifier.notify({
        sourceKind: 'github',
        dedupeKey: 'github-setup',
        title: 'Set up GitHub for the PRs tab',
        body: `${detail}. Install gh (brew install gh) and run: gh auth login`,
        target: { view: 'prs' },
      }),
    onChanged: () => changed('prs'),
    notifier,
    tracker,
  });

  return { github };
}

/** Reviews of whole PRs. */
function wireReviews(d: { core: Core; gh: GhClient; orchestrator: Orchestrator; notifier: NotificationCenter }) {
  const { repos, tracker, changed } = d.core;
  const { gh, orchestrator, notifier } = d;

  repos.prReviews.recoverInterrupted();
  const reviewer = new PrReviewer({
    repos,
    gh,
    orchestrator,
    notifier,
    tracker,
    onChanged: () => changed('prs'),
  });

  return { reviewer };
}

/** GitHub: the PR monitor, then reviews. */
export function wireGitHub(d: { core: Core; gh: GhClient; notifier: NotificationCenter; orchestrator: Orchestrator }) {
  const { github } = wirePrMonitor(d);
  const { reviewer } = wireReviews(d);

  return { github, reviewer };
}

export type GitHubWiring = ReturnType<typeof wireGitHub>;

/** (Re)schedules the PR poll. */
export function wireGitHubPolling(d: { core: Core; monitors: MonitorScheduler; github: GitHubPrMonitor }) {
  const { repos } = d.core;
  const { monitors, github } = d;

  const rescheduleGitHub = () => {
    monitors.schedule(github, readGitHubSettings(repos).pollMinutes);
  };

  return {
    rescheduleGitHub,
  };
}
