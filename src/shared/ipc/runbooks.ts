import { z } from 'zod';
import { ALERT_PRIORITIES } from '../oncall';
import type { Runbook } from '../runbooks';
import { id } from './common';

const runbookInput = z.object({
  name: z.string().min(1).max(120),
  match: z.object({
    message: z.string().max(1000).optional(),
    aliasPrefix: z.string().max(500).optional(),
    tagsAny: z.array(z.string().min(1).max(200)).max(50).optional(),
    source: z.string().max(500).optional(),
    priorities: z.array(z.enum(ALERT_PRIORITIES)).max(5).optional(),
  }),
  body: z.string().max(100_000),
  logEnv: z.string().max(40).nullable(),
  enabled: z.boolean(),
  reinvestigateOnUpdate: z.boolean(),
  autoClose: z.boolean(),
  repos: z
    .array(z.string().regex(/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/, 'owner/repo'))
    .max(10)
    .optional(),
});

export const runbooksRequests = {
  /** Runbooks. */
  'runbooks:list': z.void(),
  'runbooks:create': runbookInput,
  'runbooks:update': z.object({ id, patch: runbookInput.partial() }),
  'runbooks:delete': z.object({ id }),
  'runbooks:move': z.object({ id, dir: z.union([z.literal(-1), z.literal(1)]) }),
  /** Which runbook each recent alert would pick; `draft` tests unsaved edits of one runbook (id null = a new one). */
  'runbooks:test': z.object({ draft: z.object({ id: id.nullable(), input: runbookInput }).optional() }).optional(),
  /** paths omitted = a file dialog (Markdown files with YAML front matter). */
  'runbooks:import': z.object({ paths: z.array(z.string().min(1)).max(200).optional() }).optional(),
  /** dir omitted = a folder dialog; one .md file per runbook. */
  'runbooks:export': z.object({ dir: z.string().min(1).optional() }).optional(),
} as const;

export interface RunbooksResponses {
  'runbooks:list': Runbook[];
  'runbooks:create': Runbook;
  'runbooks:update': Runbook;
  'runbooks:delete': void;
  'runbooks:move': Runbook[];
  'runbooks:test': { alertId: string; title: string; runbookId: string | null; runbookName: string; status: 'open' | 'closed' }[];
  'runbooks:import': { imported: number; updatedDefault: boolean; errors: string[] };
  'runbooks:export': { dir: string; files: string[] } | null;
}
