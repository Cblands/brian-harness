import { z } from 'zod';
import { isSecureOrLocal } from '../loopback';

/** Zod fragments used by the request schemas of several areas. */
export const id = z.string().min(1).max(64);
/** Provider ids are user-chosen slugs, e.g. "openrouter", "ollama-local". */
export const providerId = z.string().regex(/^[a-z0-9][a-z0-9._-]{0,39}$/, 'lowercase letters, digits, . _ - (max 40)');
export const modelId = z.string().min(1).max(200);
export const period = z.enum(['day', 'week', 'month']);
export const optId = z.string().min(1).max(200).nullable();
/**
 * Where a provider's requests, and its accounts' API keys, are sent: an `https` address, or plain
 * `http` on this Mac (a local model server), with no user name in it
 * (`https://api.example@other.example` reads as one site and goes to another).
 */
export const providerBaseUrl = z
  .string()
  .max(500)
  .refine((raw) => {
    try {
      const u = new URL(raw);
      return isSecureOrLocal(u) && !u.username && !u.password;
    } catch {
      return false;
    }
  }, 'must be an https address (plain http only for localhost) with no user name in it');

/** A GitHub repository as `owner/repo`. The repo part names folders on disk, so `.` and `..` are not repositories. */
export const repoSlug = z
  .string()
  .max(140)
  .regex(/^[A-Za-z0-9-]+\/(?!\.{1,2}$)[A-Za-z0-9._-]+$/, 'owner/repo');
