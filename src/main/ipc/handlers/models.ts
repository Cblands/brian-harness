import type { modelsRequests } from '@shared/ipc/models';
import { bundleIndex, loadPriceBundle } from '../../providers/prices';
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
    'models:list': (r) => {
      const idx = bundleIndex(loadPriceBundle());
      const family = new Map(repos.providers.list().map((p) => [p.id, p.family]));
      return repos.models.list(r?.provider).map((m) => {
        const b = idx.get(`${family.get(m.provider)}::${m.id}`);
        return {
          ...m,
          bundle: b
            ? {
                inPrice: b.inPrice,
                outPrice: b.outPrice,
                cacheReadPrice: b.cacheReadPrice,
                cacheWritePrice: b.cacheWritePrice,
                asOf: b.asOf,
                sourceUrl: b.sourceUrl,
              }
            : null,
        };
      });
    },
    'models:refresh': async (r) => {
      const a = repos.accounts.get(r.accountId);
      if (!a) throw new Error('Unknown account');
      if (a.kind !== 'api') throw new Error("Model lists come from API accounts; subscriptions use the provider's model table");
      const res = await d.catalog.refreshAccount(a);
      d.changed('models');
      return { models: repos.models.list(a.provider), added: res.added.length, deprecated: res.deprecated.length };
    },
    'models:checkNow': async () => {
      const res = await d.catalog.run();
      d.changed('models');
      return { added: res.added.length, deprecated: res.deprecated.length, error: repos.settings.get('models_last_refresh_error') || null };
    },
    'models:useBundlePrice': (r) => {
      const b = loadPriceBundle().find((x) => x.family === repos.providers.get(r.provider)?.family && x.id === r.id);
      if (!b) throw new Error('The bundled price table has no entry for this model');
      const m = repos.models.useBundlePrice(r.provider, r.id, b);
      d.changed('models');
      return m;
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
