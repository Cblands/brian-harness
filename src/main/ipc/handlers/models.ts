import type { modelsRequests } from '@shared/ipc/models';
import type { AreaHandlers, HandlerDeps } from './deps';

export function modelsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'providers:list': () => repos.providers.list(),
    'providers:create': (r) => {
      const p = repos.providers.create({ id: r.id, label: r.label, family: r.family, baseUrl: r.baseUrl });
      d.changed('providers');
      return p;
    },
    'providers:update': (r) => {
      const p = repos.providers.update(r.id, r.patch);
      d.accounts.forgetAllLogins();
      d.changed('providers');
      d.changed('accounts');
      return p;
    },
    'providers:delete': (r) => {
      repos.providers.delete(r.id);
      d.changed('providers');
    },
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
    'models:create': (r) => {
      const m = repos.models.create(r);
      d.changed('models');
      return m;
    },
    'models:update': (r) => {
      const m = repos.models.update(r.provider, r.id, r.patch);
      d.changed('models');
      return m;
    },
    'models:delete': (r) => {
      repos.models.delete(r.provider, r.id);
      d.changed('models');
    },
  } satisfies AreaHandlers<typeof modelsRequests>;
}
