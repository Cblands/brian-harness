import { SkillsService } from '../skills/service';
import type { Core } from './context';

/** Skills the user installed or wrote. */
export function wireSkills(d: { core: Core }): SkillsService {
  const { repos, userDataDir, secrets, tracker, push } = d.core;

  const skills = new SkillsService({
    repos,
    ctx: { userDataDir },
    apiKey: (id) => secrets.get(id),
    tracker,
    onChanged: () => push.send('skills:changed', undefined),
  });

  return skills;
}
