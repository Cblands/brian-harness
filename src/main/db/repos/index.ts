import type { DB } from '../db';
import { createProvidersRepo } from './providers';
import { createAccountsRepo } from './accounts';
import { createPersonasRepo } from './personas';
import { createConversationsRepo } from './conversations';
import { createUsageRepo } from './usage';
import { createNotificationsRepo } from './notifications';
import { createSettingsRepo } from './settings';
import { createSearchRepo } from './search';

export { messageBodyText } from './conversations';
export { toFtsQuery } from './search';
export type { NotificationRow } from './notifications';

export function createRepos(db: DB) {
  const { providers, models } = createProvidersRepo(db);
  const { accounts, secrets, rateLimits } = createAccountsRepo(db);
  const { personas } = createPersonasRepo(db);
  const { conversations, messages } = createConversationsRepo(db);
  const { usage } = createUsageRepo(db);
  const { notifications } = createNotificationsRepo(db);
  const { settings } = createSettingsRepo(db);
  const { search } = createSearchRepo(db);

  return {
    providers,
    accounts,
    secrets,
    models,
    personas,
    conversations,
    messages,
    usage,
    rateLimits,
    notifications,
    settings,
    search,
  };
}

export type Repos = ReturnType<typeof createRepos>;
