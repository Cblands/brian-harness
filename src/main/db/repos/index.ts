import type { DB } from '../db';
import { createProvidersRepo } from './providers';
import { createPersonasRepo } from './personas';
import { createConversationsRepo } from './conversations';
import { createSettingsRepo } from './settings';
import { createSearchRepo } from './search';

export { toFtsQuery } from './search';

export function createRepos(db: DB) {
  const { models } = createProvidersRepo(db);
  const { personas } = createPersonasRepo(db);
  const { conversations, messages } = createConversationsRepo(db);
  const { settings } = createSettingsRepo(db);
  const { search } = createSearchRepo(db);

  return {
    models,
    personas,
    conversations,
    messages,
    settings,
    search,
  };
}

export type Repos = ReturnType<typeof createRepos>;
