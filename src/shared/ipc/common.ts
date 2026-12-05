import { z } from 'zod';

/** Zod fragments used by the request schemas of several areas. */
export const id = z.string().min(1).max(64);
/** Provider ids are user-chosen slugs, e.g. "openrouter", "ollama-local". */
export const providerId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, 'lowercase letters, digits, . _ - (max 40)');
export const modelId = z.string().min(1).max(200);
export const period = z.enum(['day', 'week', 'month']);
export const optId = z.string().min(1).max(200).nullable();
/**
 * Where a provider's requests, and its accounts' API keys, are sent: an http(s) address with no user
 * name in it (`https://api.example@other.example` reads as one site and goes to another).
 */
export const providerBaseUrl = z
  .string()
  .max(500)
  .refine((raw) => {
    try {
      const u = new URL(raw);
      return (u.protocol === 'https:' || u.protocol === 'http:') && !u.username && !u.password;
    } catch {
      return false;
    }
  }, 'must be an http(s) address with no user name in it');
