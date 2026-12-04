import type { Persona } from '@shared/types';

const BASE = 'You are a helpful assistant in a desktop chat app. Use Markdown when it helps.';

/**
 * Assembles the stable system prefix sent on every turn by every backend. Order is
 * fixed (base → core profile → persona) so the prefix stays byte-identical across turns
 * for prompt caching. `profile` is the brain's core profile (Settings › Profile).
 */
export function buildSystemPrompt(parts: { persona: Persona | null; profile?: string | null }): string {
  return [BASE, parts.profile?.trim(), parts.persona?.systemPrompt.trim()].filter(Boolean).join('\n\n');
}
