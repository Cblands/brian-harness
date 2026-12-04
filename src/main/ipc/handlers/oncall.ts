import type { oncallRequests } from '@shared/ipc/oncall';
import type { AreaHandlers, HandlerDeps } from './deps';

export function oncallHandlers(d: HandlerDeps) {
  return {
    'oncall:getSettings': () => d.oncall.settings(),
    'oncall:setSettings': (r) => d.oncall.setSettings(r ?? {}),
    'oncall:setSecret': (r) => d.oncall.setSecret(r.name, r.value),
    'oncall:testQuery': (r) => d.onCallMonitor.testQuery(r.query, r.team),
    'oncall:status': () => d.oncall.status(),
    'oncall:pollNow': async () => {
      await d.onCallMonitor.poll(true);
      return d.oncall.status();
    },
    'oncall:awsProfiles': () => d.oncallExtras.awsProfiles(),
    'oncall:checkSources': () => d.oncallExtras.checkSources(),
    'oncall:awsLogin': (r) => d.oncallExtras.awsLogin(r.profile),
    'alerts:list': () => d.oncall.list(),
    'alerts:get': (r) => d.oncall.detail(r.id),
    // The On-call view's Ack / Add note / Close buttons: the user clicked and confirmed.
    'alerts:propose': (r) => d.onCallWrites.propose(r.kind, r.id, { note: r.note, confirmed: true }),
  } satisfies AreaHandlers<typeof oncallRequests>;
}
