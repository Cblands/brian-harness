import type { modelsRequests } from '@shared/ipc/models';
import type { AreaHandlers, HandlerDeps } from './deps';

export function modelsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'models:list': (r) => repos.models.list(r?.provider),
    'models:refresh': async (r) => {
      const a = repos.accounts.get(r.accountId);
      if (!a) throw new Error('Unknown account');
      if (a.kind !== 'api') throw new Error("Model lists come from API accounts; subscriptions use the provider's model table");
      const list = await d.registry.forAccount(a).listModels(a, d.secrets.get(a.id));
      const added = repos.models.upsertDiscovered(list);
      d.changed('models');
      return { models: repos.models.list(a.provider), added };
    },
  } satisfies AreaHandlers<typeof modelsRequests>;
}
