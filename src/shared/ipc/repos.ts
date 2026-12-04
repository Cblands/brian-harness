import { z } from 'zod';
import type { RepoInfo } from '../pipelines';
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
    localPath: z.string().max(1000).startsWith('/', 'absolute path').nullable(),
    defaultBranch: z.string().max(200).nullable(),
    testCommand: command,
    lintCommand: command,
    setupCommand: command,
    pipelineId: optId,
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
} as const;

export interface ReposResponses {
  'repos:list': RepoInfo[];
  'repos:add': RepoInfo;
  'repos:update': RepoInfo;
  'repos:delete': void;
  'repos:pickCheckout': RepoInfo | null;
  'repos:detect': RepoInfo;
  'repos:clone': RepoInfo;
}
