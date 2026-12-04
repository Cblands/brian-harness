import { z } from 'zod';

/** Zod fragments used by the request schemas of several areas. */
export const id = z.string().min(1).max(64);
export const providerId = z.enum(['anthropic', 'openai']);
export const modelId = z.string().min(1).max(200);
export const period = z.enum(['day', 'week', 'month']);
