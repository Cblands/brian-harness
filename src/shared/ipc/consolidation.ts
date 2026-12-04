import { z } from 'zod';
import type { ProfileSuggestion } from '../brain';
import { id } from './common';

export const consolidationRequests = {
  'brain:profileSuggestions': z.void(),
  'brain:applyProfileSuggestion': z.object({ id, text: z.string().min(1).max(300).optional(), section: z.string().min(1).max(80).optional() }),
  'brain:dismissProfileSuggestion': z.object({ id }),
  'brain:consolidateNow': z.void(),
} as const;

export interface ConsolidationResponses {
  'brain:profileSuggestions': ProfileSuggestion[];
  'brain:applyProfileSuggestion': ProfileSuggestion[];
  'brain:dismissProfileSuggestion': ProfileSuggestion[];
  'brain:consolidateNow': { runId: string | null };
}
