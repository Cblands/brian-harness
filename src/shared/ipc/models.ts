import { z } from 'zod';
import type { ModelInfo } from '../types';
import { id, providerId } from './common';

export const modelsRequests = {
  'models:list': z.object({ provider: providerId.optional() }).optional(),
  'models:refresh': z.object({ accountId: id }),
} as const;

export interface ModelsResponses {
  'models:list': ModelInfo[];
  'models:refresh': { models: ModelInfo[]; added: number };
}

export interface ModelsPushes {
  'models:changed': void;
}
