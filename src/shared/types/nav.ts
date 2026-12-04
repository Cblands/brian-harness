export type NavTarget =
  | { view: 'inbox' }
  | { view: 'chat'; conversationId?: string; messageId?: string }
  | { view: 'accounts'; accountId?: string }
  | { view: 'usage'; accountId?: string }
  | { view: 'personas' }
  | { view: 'search'; q?: string };
