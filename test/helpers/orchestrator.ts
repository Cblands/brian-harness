import type { ChatBackend } from '../../src/main/backends/types';
import { Orchestrator, type OrchestratorDeps } from '../../src/main/chat/orchestrator';
import { testRegistry } from './backends';

type Wiring = Pick<OrchestratorDeps, 'repos'> & Partial<Omit<OrchestratorDeps, 'repos'>> & { backends?: ChatBackend[] };

/**
 * An orchestrator on `repos`. `backends` are the fakes that serve its turns (or pass a `registry`). Unless the test passes its own:
 * no account has a stored API key, notifications are dropped and turn events go nowhere.
 */
export function testOrchestrator({ backends, registry, ...deps }: Wiring): Orchestrator {
  return new Orchestrator({
    registry: registry ?? testRegistry(backends),
    secrets: { get: () => null, has: () => false },
    notifier: { notify: () => {} },
    emit: () => {},
    ...deps,
  });
}
