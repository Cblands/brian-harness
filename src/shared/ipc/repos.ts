import { z } from 'zod';
import type { RepoDiscoveryInfo, RepoInfo } from '../pipelines';
import { id, optId } from './common';

const repoSlug = z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'owner/repo');
const command = z
  .string()
  .trim()
  .max(1000)
  .nullable()
  .transform((v) => v || null);
const repoPatch = z
  .object({
    /** Only cleared here (Brian then uses its own clone). `repos:pickCheckout` and `repos:detect` set it, after checking the folder is a clone of the repo. */
    localPath: z.null(),
    defaultBranch: z.string().max(200).nullable(),
    testCommand: command,
    lintCommand: command,
    setupCommand: command,
    pipelineId: optId,
    related: z.array(repoSlug).max(20),
  })
  .partial();

export const reposRequests = {
  'repos:list': z.void(),
  'repos:add': z.object({ slug: repoSlug }),
  'repos:update': z.object({ id, patch: repoPatch }),
  'repos:delete': z.object({ id }),
  /** Folder dialog; the folder must be a clone of the repo. */
  'repos:pickCheckout': z.object({ id }),
  /** Looks for an existing clone in the usual places under the home folder. */
  'repos:detect': z.object({ id }),
  /** Makes Brian's own partial clone now (otherwise it happens on first use). */
  'repos:clone': z.object({ id }),
  /** Settings › Repos fills itself: on/off, what was removed, a clone scan, a team check, command suggestions. */
  'repos:discovery': z.void(),
  'repos:setDiscovery': z.object({ enabled: z.boolean() }),
  'repos:discoverNow': z.void(),
  'repos:scanClones': z.void(),
  'repos:undismiss': z.object({ slug: z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/) }),
  'repos:suggestCommands': z.object({ id }),
} as const;

export interface ReposResponses {
  'repos:list': RepoInfo[];
  'repos:add': RepoInfo;
  'repos:update': RepoInfo;
  'repos:delete': void;
  'repos:pickCheckout': RepoInfo | null;
  'repos:detect': RepoInfo;
  'repos:clone': RepoInfo;
  'repos:discovery': RepoDiscoveryInfo;
  'repos:setDiscovery': RepoDiscoveryInfo;
  'repos:discoverNow': { added: number };
  'repos:scanClones': { added: number; linked: number };
  'repos:undismiss': RepoDiscoveryInfo;
  'repos:suggestCommands': { testCommand: string | null; lintCommand: string | null; setupCommand: string | null; from: string[] };
}
