import type { autonomyRequests } from '@shared/ipc/autonomy';
import type { AreaHandlers, HandlerDeps } from './deps';

export function autonomyHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'proposals:list': (r) => repos.proposals.list({ status: r?.status, limit: r?.limit }),
    'proposals:approve': async (r) => (await d.proposals.approve(r.id, { raise: r.raise })).proposal,
    'proposals:reject': (r) => d.proposals.reject(r.id),
    'autonomy:list': () => repos.autonomy.list(),
    'autonomy:set': (r) => {
      repos.autonomy.set(r.kind, r.level);
      d.autonomyChanged();
      return repos.autonomy.list();
    },
    'autonomy:panic': () => {
      const n = repos.autonomy.allToObserve();
      d.autonomyChanged();
      return n;
    },
  } satisfies AreaHandlers<typeof autonomyRequests>;
}
