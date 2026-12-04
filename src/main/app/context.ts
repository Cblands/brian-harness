import type { DB } from '../db/db';
import type { Repos } from '../db/repos/index';
import type { ProcessRegistry } from '../platform/procs';
import type { PushBus } from '../platform/push';

/**
 * What nearly every wiring stage needs: storage and the push bus to the renderers.
 * Built once by wireCore (core.ts) and never mutated.
 */
export interface Core {
  userDataDir: string;
  db: DB;
  repos: Repos;
  push: PushBus;
  procs: ProcessRegistry;
}
