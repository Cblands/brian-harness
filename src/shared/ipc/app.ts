import { z } from 'zod';
import type { BrianToolInfo } from '../tools';
import type { BackendStatus, NavTarget, ToolInfo } from '../types';

const navTarget = z.custom<NavTarget>((v) => typeof v === 'object' && v !== null && 'view' in v);

export const appRequests = {
  'backends:status': z.void(),
  'app:openMain': z.object({ target: navTarget.optional() }).optional(),
  'app:hidePopover': z.void(),
  /** Versions of the CLIs Brian runs (claude, codex, gh, git). */
  'tools:versions': z.void(),
  /** Brian's tool registry (built-ins and connected MCP servers). */
  'tools:list': z.void(),
  'app:openDataFolder': z.void(),
} as const;

export interface AppResponses {
  'backends:status': BackendStatus[];
  'app:openMain': void;
  'app:hidePopover': void;
  'tools:versions': ToolInfo[];
  'tools:list': BrianToolInfo[];
  'app:openDataFolder': void;
}

export interface AppPushes {
  'app:navigate': NavTarget;
}
