import { z } from 'zod';
import type { GitHubSettings, GitHubStatus, TeamMembers } from '../types';

export const githubRequests = {
  'github:myTeams': z.void(),
  /** refresh: re-fetch from GitHub instead of the 12-hour cache. */
  'github:teamMembers': z.object({ refresh: z.boolean().optional() }).optional(),
  'github:status': z.void(),
  'github:getSettings': z.void(),
  'github:setSettings': z
    .object({
      teammates: z.array(z.string().regex(/^[A-Za-z0-9-]{1,39}$/, 'GitHub login')).max(50),
      teams: z.array(z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'org/team-slug')).max(20),
      owners: z.array(z.string().regex(/^[A-Za-z0-9-]{1,39}$/, 'GitHub owner')).max(20),
      pollMinutes: z.number().int().min(0).max(60),
      maxDiffChars: z.number().int().min(5_000).max(1_000_000),
      inlineDiffChars: z.number().int().min(1_000).max(1_000_000),
      followUp: z.object({
        enabled: z.boolean(),
        quietMinutes: z.number().int().min(0).max(240),
        dailyCap: z.number().int().min(1).max(100),
        reReviewLines: z.number().int().min(10).max(100_000),
      }),
      reviewMode: z.enum(['agent', 'diff']),
      reviewEffort: z.enum(['default', 'low', 'medium', 'high', 'xhigh', 'max']),
      reviewRelated: z.boolean(),
      includeBots: z.boolean(),
      autoTeammates: z.boolean(),
      starred: z.array(z.string().regex(/^[A-Za-z0-9-]{1,39}$/, 'GitHub login')).max(200),
      inboxTiers: z.record(z.string(), z.enum(['attention', 'activity', 'off'])),
      starredAttention: z.boolean(),
      /** owner/repo → absolute path of an existing local checkout (used for conflict resolution). */
      localRepos: z.record(z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'owner/repo'), z.string().min(1).max(1000).startsWith('/', 'absolute path')),
    })
    .partial(),
} as const;

export interface GithubResponses {
  'github:myTeams': string[];
  'github:teamMembers': TeamMembers;
  'github:status': GitHubStatus;
  'github:getSettings': GitHubSettings;
  'github:setSettings': GitHubSettings;
}
