import { z } from 'zod';
import type { IssueStub, IssueWork, IssueWorkDetail, IssueWorkSettings } from '../issues';
import { id, modelId, optId, repoSlug } from './common';

const issue = z.object({ repo: repoSlug, number: z.number().int().positive().max(1_000_000_000) });

export const issuesRequests = {
  /** The open issues assigned to me in the repositories of Settings › Repos (asks GitHub). */
  'issues:assigned': z.void(),
  /** Work started from issues, newest first. */
  'issues:list': z.void(),
  /** One piece of work, with the proposal to open its pull request while that waits. */
  'issues:get': z.object({ id }),
  /** Reads the issue and starts planning (read-only). Returns the work already running on that issue, if any. */
  'issues:start': issue,
  /** My go: a coding agent makes the planned change, the tests run, Brian commits and proposes the pull request. Also the retry. */
  'issues:implement': z.object({ id }),
  /** Offers the pull request of a waiting commit again, after a push or a pull request that failed. */
  'issues:proposeAgain': z.object({ id }),
  /** Ends the running agent, or gives up a commit that waits for its pull request. */
  'issues:stop': z.object({ id }),
  'issues:getSettings': z.void(),
  'issues:setSettings': z.object({ accountId: optId.optional(), modelId: modelId.nullable().optional(), implementAfterPlan: z.boolean().optional() }),
} as const;

export interface IssuesResponses {
  'issues:assigned': IssueStub[];
  'issues:list': IssueWork[];
  'issues:get': IssueWorkDetail;
  'issues:start': IssueWork;
  'issues:implement': IssueWork;
  'issues:proposeAgain': IssueWork;
  'issues:stop': IssueWork;
  'issues:getSettings': IssueWorkSettings;
  'issues:setSettings': IssueWorkSettings;
}

export interface IssuesPushes {
  /** Issue work started, moved on or ended, or its settings changed. */
  'issues:changed': void;
}
