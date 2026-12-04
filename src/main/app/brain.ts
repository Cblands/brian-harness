import { app } from 'electron';
import { createBrain, type Brain } from '../brain';
import type { Jobs } from '../jobs/jobs';
import type { Core, Ref } from './context';

/**
 * The brain: notes with retrieval and the indexer (createBrain), then the embeddings backfill.
 */
export function wireBrain(d: { core: Core; brainRef: Ref<Brain>; jobs: Jobs }) {
  const { db, repos, secrets, tracker, push } = d.core;
  const { brainRef, jobs } = d;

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
  // Notes written while Brian was closed (or before embeddings were on) get their vectors.
  const brainBackfillTimer = setTimeout(() => brain.indexer.backfill(), 10_000);

  return { brain, brainBackfillTimer };
}
