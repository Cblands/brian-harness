import { z } from 'zod';

/** Zod fragments used by the request schemas of several areas. */
export const id = z.string().min(1).max(64);
/** Provider ids are user-chosen slugs, e.g. "openrouter", "ollama-local". */
export const providerId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, 'lowercase letters, digits, . _ - (max 40)');
export const modelId = z.string().min(1).max(200);
export const period = z.enum(['day', 'week', 'month']);
export const optId = z.string().min(1).max(200).nullable();
