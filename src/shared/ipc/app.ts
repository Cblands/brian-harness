import { z } from 'zod';
import type { BackendStatus, NavTarget } from '../types';

const navTarget = z.custom<NavTarget>((v) => typeof v === 'object' && v !== null && 'view' in v);

export const appRequests = {
  'backends:status': z.void(),
  'app:openMain': z.object({ target: navTarget.optional() }).optional(),
  'app:hidePopover': z.void(),
} as const;

export interface AppResponses {
  'backends:status': BackendStatus[];
  'app:openMain': void;
  'app:hidePopover': void;
}

export interface AppPushes {
  'app:navigate': NavTarget;
}
