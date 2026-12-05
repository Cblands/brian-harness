import { app } from 'electron';
import { testEnv, testing } from '../platform/testMode';
import { createBrain, type Brain } from '../brain';
import { Briefs } from '../brain/briefs';
import { CheapModel } from '../brain/cheap';
import { Consolidator } from '../brain/consolidation';
import { Digests } from '../brain/digests';
import { Episodes } from '../brain/episodes';
import { Exemplars } from '../brain/exemplars';
import type { Orchestrator } from '../chat/orchestrator';
import type { Inbox } from '../inbox/inbox';
import type { NotificationCenter } from '../inbox/notifications';
import type { Jobs } from '../jobs/jobs';
import type { Core, Ref } from './context';

/**
 * The brain: notes with retrieval and the indexer (createBrain), then the cheap-tier background
 * work that learns from what Brian does (episodes, exemplars), then the embeddings backfill.
 */
export function wireBrain(d: { core: Core; brainRef: Ref<Brain>; jobs: Jobs; orchestrator: Orchestrator }) {
  const { db, repos, secrets, registry, tracker, push } = d.core;
  const { brainRef, jobs, orchestrator } = d;

  const brain = (brainRef.current = createBrain({
    db,
    repos,
    appPath: app.getAppPath(),
    secret: (id) => secrets.get(id),
    jobs,
    tracker,
    onChanged: () => push.send('brain:changed', undefined),
  }));
  console.log(`[brain] vector search: ${brain.vecStatus.available ? `sqlite-vec ${brain.vecStatus.version}` : `unavailable (${brain.vecStatus.error})`}`);
  // The brain's background work on the cheap tier: digests, what was learned. Test
  // builds (smoke) skip it unless asked, so no profile's real CLI login is used behind their back.
  const brainBackground = !testing() || testEnv('BRIAN_BRAIN_BACKGROUND') === '1';
  const cheap = new CheapModel({ repos, registry, secrets, orchestrator });
  const episodes = new Episodes({ repos, cheap, tracker, background: () => brainBackground });
  const exemplars = new Exemplars({ repos, cheap, search: brain.search, tracker, background: () => brainBackground });
  // Notes written while Brian was closed (or before embeddings were on) get their vectors.
  const brainBackfillTimer = setTimeout(() => brain.indexer.backfill(), 10_000);

  return { brain, brainBackground, cheap, episodes, exemplars, brainBackfillTimer };
}

/** Digests: cheap-tier summaries per repo, runbook and agent, checked every 10 minutes. */
export function wireDigests(d: { core: Core; cheap: CheapModel; jobs: Jobs; brainBackground: boolean }) {
  const { db, repos, tracker, push } = d.core;
  const { cheap, jobs, brainBackground } = d;

  const digests = new Digests({ db, repos, cheap, jobs, tracker, onChanged: () => push.send('brain:changed', undefined) });
  const digestTimer = setInterval(() => brainBackground && void digests.tick(), 600_000);
  const digestFirst = setTimeout(() => brainBackground && void digests.tick(), 90_000);

  return { digests, digestTimer, digestFirst };
}

/** Consolidation: merges and prunes notes; run by its built-in agent (see wireAgents). */
export function wireConsolidation(d: { core: Core; cheap: CheapModel }): Consolidator {
  const { db, repos, tracker } = d.core;
  const { cheap } = d;

  const consolidator = new Consolidator({ db, repos, cheap, tracker });

  return consolidator;
}

/** Briefs: written by their built-in agent from the digests and the inbox. */
export function wireBriefs(d: { core: Core; digests: Digests; inbox: Inbox; notifier: NotificationCenter }): Briefs {
  const { db, repos, tracker } = d.core;
  const { digests, inbox, notifier } = d;

  return new Briefs({ db, repos, digests, inboxItems: () => inbox.list(), notifier, tracker });
}
