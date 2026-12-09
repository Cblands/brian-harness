import type { issuesRequests } from '@shared/ipc/issues';
import type { AreaHandlers, HandlerDeps } from './deps';

export function issuesHandlers(d: HandlerDeps) {
  return {
    'issues:assigned': () => d.issues.assigned(),
    'issues:list': () => d.issues.list(),
    'issues:get': (r) => {
      const work = d.issues.get(r.id);
      if (!work) throw new Error('Unknown issue work');
      return { work, proposal: d.issues.proposalFor(r.id) };
    },
    // The agent runs go on after the answer; how they end is in the work's row and the Inbox.
    'issues:start': async (r) => (await d.issues.start(r, 'manual')).work,
    'issues:implement': (r) => d.issues.implement(r.id).work,
    'issues:proposeAgain': (r) => d.issues.proposeAgain(r.id),
    'issues:stop': (r) => d.issues.stop(r.id),
    'issues:getSettings': () => d.issues.settings(),
    'issues:setSettings': (r) => d.issues.setSettings(r),
  } satisfies AreaHandlers<typeof issuesRequests>;
}
