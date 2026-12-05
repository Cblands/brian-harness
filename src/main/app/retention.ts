import { Retention } from '../retention/retention';
import type { Core } from './context';

/** History clean-up: once shortly after startup, then daily. */
export function wireRetention(d: { core: Core }): Retention {
  const retention = new Retention(d.core.repos);
  retention.start();
  return retention;
}
