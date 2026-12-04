import type { inboxRequests } from '@shared/ipc/inbox';
import type { AreaHandlers, HandlerDeps } from './deps';

export function inboxHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'inbox:list': () => d.inbox.list(),
    'inbox:count': () => d.inbox.count(),
    'inbox:resolve': (r) => d.inbox.resolve(r.id),
    'inbox:resolveMany': (r) => d.inbox.resolveMany(r.ids),
    'inbox:opened': (r) => d.inbox.opened(r.id),
    'inbox:learn': () => repos.notifications.learn(Date.now() - 30 * 86_400_000).map((x) => ({ ...x, suggest: x.raised >= 10 && x.opened / x.raised < 0.2 })),
    'mutes:list': () => repos.mutes.list(),
    'mutes:add': (r) => {
      repos.mutes.add(r.kind, r.value.trim(), r.days === null ? null : Date.now() + r.days * 86_400_000);
      // Already-open attention rows from the muted source move to Activity now.
      const ids = repos.prs
        .listOpen()
        .filter((p) =>
          r.kind === 'pr'
            ? p.id === r.value
            : r.kind === 'repo'
              ? p.repo.toLowerCase() === r.value.toLowerCase()
              : (p.authorLogin ?? '').toLowerCase() === r.value.toLowerCase(),
        )
        .map((p) => p.id);
      if (repos.notifications.demotePrs(r.kind === 'pr' ? [r.value] : ids)) d.inboxChanged();
      return repos.mutes.list();
    },
    'mutes:remove': (r) => {
      repos.mutes.remove(r.id);
      return repos.mutes.list();
    },
  } satisfies AreaHandlers<typeof inboxRequests>;
}
