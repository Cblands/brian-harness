import type { Persona } from '@shared/types';
import { UNTRUSTED_RULE } from '@shared/untrusted';

const BASE = 'You are a helpful assistant in a desktop chat app. Use Markdown when it helps.';

/**
 * Assembles the stable system prefix sent on every turn by every backend. Order is
 * fixed (base → rule for outside text → core profile → persona) so the prefix stays byte-identical
 * across turns for prompt caching. `profile` is the brain's core profile (Settings › Profile).
 *
 * The rule comes before the profile and the persona because both can be edited, and a persona
 * that says nothing about quoted material must not be a run without the rule.
 */
export function buildSystemPrompt(parts: { persona: Persona | null; profile?: string | null }): string {
  return [BASE, UNTRUSTED_RULE, parts.profile?.trim(), parts.persona?.systemPrompt.trim()].filter(Boolean).join('\n\n');
}
