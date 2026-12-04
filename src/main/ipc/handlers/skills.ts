import type { skillsRequests } from '@shared/ipc/skills';
import type { AreaHandlers, HandlerDeps } from './deps';

export function skillsHandlers(d: HandlerDeps) {
  return {
    'skills:list': () => d.skills.list(),
    'skills:options': () => d.skills.options(),
    'skills:create': (r) => d.skills.create(r),
    'skills:update': (r) => d.skills.update(r.id, r.patch),
    'skills:delete': (r) => d.skills.delete(r.id),
    'skills:setTargets': (r) => d.skills.setTargets(r.id, r.targets),
    'skills:import': async (r) => {
      const path = r?.path ?? (await d.pickFolder());
      return path ? d.skills.importFolder(path) : null;
    },
    'skills:export': async (r) => {
      const path = r.path ?? (await d.pickFolder());
      return path ? d.skills.exportFolder(r.id, path) : null;
    },
    'skills:refreshProvider': (r) => d.skills.refreshAnthropic(r.accountId),
  } satisfies AreaHandlers<typeof skillsRequests>;
}
