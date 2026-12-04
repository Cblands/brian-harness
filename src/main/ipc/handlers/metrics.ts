import type { metricsRequests } from '@shared/ipc/metrics';
import { metricsSummary } from '../../metrics/metrics';
import type { AreaHandlers, HandlerDeps } from './deps';

export function metricsHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'metrics:summary': (r) =>
      metricsSummary(d.db, r, {
        account: (id) => repos.accounts.get(id)?.label ?? 'deleted account',
        provider: (id) => repos.providers.get(id)?.label ?? id,
      }),
  } satisfies AreaHandlers<typeof metricsRequests>;
}
