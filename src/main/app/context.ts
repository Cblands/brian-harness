import type { BackendRegistry } from '../backends/registry';
import type { BackendContext } from '../backends/types';
import type { DB } from '../db/db';
import type { Repos } from '../db/repos/index';
import type { Tracker } from '../metrics/metrics';
import type { ProcessRegistry } from '../platform/procs';
import type { PushBus } from '../platform/push';
import type { KeychainKeyedSecrets, KeychainSecrets } from '../providers/secrets';
import type { AdminKeys } from '../usage/usageSync';

/** Tells every renderer that one of the app-wide lists changed. */
export type Changed = (what: 'accounts' | 'conversations' | 'usage' | 'providers' | 'models' | 'prs') => void;

/**
 * What nearly every wiring stage needs: storage, the push bus to the renderers, metrics, the
 * backends and the secret stores. Built once by wireCore (core.ts) and never mutated.
 */
export interface Core {
  userDataDir: string;
  db: DB;
  repos: Repos;
  push: PushBus;
  tracker: Tracker;
  /** The context every backend gets (called `ctx` in the handler deps). */
  ctx: BackendContext;
  registry: BackendRegistry;
  secrets: KeychainSecrets;
  keyedSecrets: KeychainKeyedSecrets;
  adminKeys: AdminKeys;
  procs: ProcessRegistry;
  changed: Changed;
}

/**
 * A late-bound service: two services need each other, so the first one built reaches the second
 * through this, and the stage that builds the second fills it in.
 */
export interface Ref<T> {
  current: T | null;
}
