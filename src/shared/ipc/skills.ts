import { z } from 'zod';
import type { CustomSkill, SkillOption } from '../skills';
import { id } from './common';

const skillInput = z.object({
  name: z.string().min(1).max(64),
  description: z.string().min(1).max(1024),
  body: z.string().min(1).max(200_000),
  files: z.array(z.object({ path: z.string().min(1).max(300), content: z.string().max(500_000) })).max(100),
});

export const skillsRequests = {
  'skills:list': z.void(),
  'skills:options': z.void(),
  'skills:create': skillInput,
  'skills:update': z.object({ id, patch: skillInput.partial().extend({ enabled: z.boolean().optional() }) }),
  'skills:delete': z.object({ id }),
  /** Sync targets: 'anthropic:<account id>' or 'cli:<account id>'. */
  'skills:setTargets': z.object({ id, targets: z.array(z.string().min(5).max(100)).max(50) }),
  /** path omitted = folder dialog. */
  'skills:import': z.object({ path: z.string().min(1).optional() }).optional(),
  'skills:export': z.object({ id, path: z.string().min(1).optional() }),
  /** Lists Anthropic's managed skills with an API account's key. */
  'skills:refreshProvider': z.object({ accountId: id }),
} as const;

export interface SkillsResponses {
  'skills:list': CustomSkill[];
  'skills:options': SkillOption[];
  'skills:create': CustomSkill;
  'skills:update': CustomSkill;
  'skills:delete': void;
  'skills:setTargets': CustomSkill;
  'skills:import': CustomSkill | null;
  'skills:export': string | null;
  'skills:refreshProvider': SkillOption[];
}

export interface SkillsPushes {
  'skills:changed': void;
}
