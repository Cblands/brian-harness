import { z } from 'zod';
import type { BrianToolInfo } from '../tools';
import { NAV_VIEWS } from '../types/nav';
import type { BackendStatus, NavTarget, ToolInfo } from '../types';

/** Where to open the main window: a known view, with ids, tab names and search text as its only other fields. */
const navShape = z.object({ view: z.enum(NAV_VIEWS) }).catchall(z.union([z.string().max(500), z.number()]));
const navTarget = z.custom<NavTarget>((v) => navShape.safeParse(v).success, 'not a place in the app');

export const appRequests = {
  'backends:status': z.void(),
  'app:openMain': z.object({ target: navTarget.optional() }).optional(),
  'app:hidePopover': z.void(),
  /** Versions of the CLIs Brian runs (claude, codex, gh, git). */
  'tools:versions': z.void(),
  /** Brian's tool registry (built-ins and connected MCP servers). */
  'tools:list': z.void(),
  /** Opens a file a model produced (only inside the attachments folder). */
  'app:openFile': z.object({ path: z.string().min(1).max(2000) }),
  'app:openDataFolder': z.void(),
} as const;

export interface AppResponses {
  'backends:status': BackendStatus[];
  'app:openMain': void;
  'app:hidePopover': void;
  'tools:versions': ToolInfo[];
  'tools:list': BrianToolInfo[];
  /** `revealed`: not a document, so it was shown in Finder and not opened. */
  'app:openFile': 'opened' | 'revealed';
  'app:openDataFolder': void;
}

export interface AppPushes {
  'app:navigate': NavTarget;
}
