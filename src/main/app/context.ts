import type { BackendRegistry } from '../backends/registry';
import type { BackendContext } from '../backends/types';
import type { DB } from '../db/db';
import type { Repos } from '../db/repos/index';
import type { ProcessRegistry } from '../platform/procs';
import type { PushBus } from '../platform/push';

/**
 * What nearly every wiring stage needs: storage, the push bus to the renderers, the
 * backends. Built once by wireCore (core.ts) and never mutated.
 */
export interface Core {
  userDataDir: string;
  db: DB;
  repos: Repos;
  push: PushBus;
  /** The context every backend gets. */
  ctx: BackendContext;
  registry: BackendRegistry;
  procs: ProcessRegistry;
}
