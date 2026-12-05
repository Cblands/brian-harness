import { GitHubWrites, registerGitHubExecutors, type GitHubWriteDeps } from '../../src/main/github/actions';
import { Proposals } from '../../src/main/autonomy/proposals';
import type { Repos } from '../../src/main/db/repos/index';
import { Jobs } from '../../src/main/jobs/jobs';
import type { Tracker } from '../../src/main/metrics/metrics';
import { yes } from './confirm';

const unused = new Proxy(
  {},
  {
    get: () => () => {
      throw new Error('not wired in this test');
    },
  },
);

/** Proposals + the GitHub executors + the write buttons, as the app wires them. */
export function makeWrites(
  repos: Repos,
  deps: Partial<Omit<GitHubWriteDeps, 'repos'>>,
  opts: { tracker?: Pick<Tracker, 'track'>; notes?: { title: string; tier?: string }[] } = {},
) {
  const jobs = new Jobs(repos, () => {});
  const proposals = new Proposals({
    confirm: yes,
    repos,
    jobs,
    tracker: opts.tracker,
    notifier: {
      notify: (n) => {
        opts.notes?.push({ title: n.title, tier: n.tier });
        return true;
      },
    },
    onChanged: () => {},
  });
  const d = {
    repos,
    reviewer: deps.reviewer ?? (unused as GitHubWriteDeps['reviewer']),
    commentReviewer: deps.commentReviewer ?? (unused as GitHubWriteDeps['commentReviewer']),
    conflictResolver: deps.conflictResolver ?? (unused as GitHubWriteDeps['conflictResolver']),
    prActions: deps.prActions ?? (unused as GitHubWriteDeps['prActions']),
  };
  registerGitHubExecutors(proposals, d);
  return { proposals, writes: new GitHubWrites(proposals, d), jobs };
}
