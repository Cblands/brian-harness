import { z } from 'zod';
import { ONBOARDING_STEP_IDS, type OnboardingDetect, type OnboardingMetrics, type OnboardingState, type OnboardingView } from '../onboarding';
import { CLEAR_KINDS, CLEAR_WORD, RESET_WORD, type ClearResult } from '../reset';
import type { ConfigExport, ImportSummary } from '../types';
import { id } from './common';

export const setupRequests = {
  /** path omitted = show a save/open dialog. */
  'config:export': z.object({ path: z.string().min(1).optional() }).optional(),
  'config:import': z.object({ path: z.string().min(1).optional() }).optional(),
  /** First run (no accounts): whether the one-time start choice is still to be made. */
  'setup:firstRun': z.void(),
  /** The one-time start choice: everything at Observe, or import a teammate's config file. */
  'setup:choose': z.object({ choice: z.enum(['observe', 'import']), path: z.string().min(1).optional() }),
  /**
   * Danger zone, Settings page only (main window): the typed word is required here too.
   * Reset writes the marker and restarts; the next start empties Brian's data folder.
   */
  'app:reset': z.object({ confirm: z.literal(RESET_WORD) }),
  'data:clear': z.object({ what: z.enum(CLEAR_KINDS), confirm: z.literal(CLEAR_WORD) }),
  /** Onboarding wizard: saved step, outcomes, connection tests. */
  'onboarding:get': z.void(),
  'onboarding:goto': z.object({ step: z.enum(ONBOARDING_STEP_IDS) }),
  'onboarding:advance': z.object({
    from: z.enum(ONBOARDING_STEP_IDS),
    outcome: z.enum(['done', 'skipped']),
    to: z.enum(ONBOARDING_STEP_IDS),
  }),
  'onboarding:finish': z.void(),
  'onboarding:restart': z.void(),
  'onboarding:trackTest': z.object({ step: z.enum(ONBOARDING_STEP_IDS), ok: z.boolean(), detail: z.string().max(2000).optional() }),
  'onboarding:detect': z.void(),
  'onboarding:testModel': z.object({ accountId: id }),
  'onboarding:testGithub': z.void(),
  'onboarding:metrics': z.void(),
} as const;

export interface SetupResponses {
  /** null when the dialog was cancelled. */
  'config:export': { path: string; config: ConfigExport } | null;
  'config:import': { path: string; summary: ImportSummary } | null;
  'setup:firstRun': { pending: boolean };
  'setup:choose': { pending: boolean; imported: { path: string; summary: ImportSummary } | null };
  'app:reset': { restarting: true };
  'data:clear': ClearResult;
  'onboarding:get': OnboardingView;
  'onboarding:goto': OnboardingState;
  'onboarding:advance': OnboardingState;
  'onboarding:finish': OnboardingState;
  'onboarding:restart': OnboardingState;
  'onboarding:trackTest': void;
  'onboarding:detect': OnboardingDetect;
  'onboarding:testModel': { account: string; model: string; text: string; costUsd: number };
  'onboarding:testGithub': { login: string; count: number };
  'onboarding:metrics': OnboardingMetrics;
}
