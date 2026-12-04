import type { AccountView } from '@shared/types';

export type ActiveWithin = 7 | 30 | 90 | 'any';

/** `disabled` as a string is shown as the reason. */
export type MenuItem = { key: string; label: string; hint?: string; disabled?: string | boolean; danger?: boolean; run(): unknown } | 'sep';

export const isClaudeSubscription = (a: AccountView) => a.kind === 'cli' && a.family === 'anthropic' && a.enabled;

export type Choice = { accountId: string | null; providerId: string | null; modelId: string | null };
