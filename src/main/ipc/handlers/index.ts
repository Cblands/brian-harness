import { accountsHandlers } from './accounts';
import { agentsHandlers } from './agents';
import { appHandlers } from './app';
import { auditHandlers } from './audit';
import { autonomyHandlers } from './autonomy';
import { brainHandlers } from './brain';
import { chatHandlers } from './chat';
import { commentReviewsHandlers } from './commentReviews';
import { conflictsHandlers } from './conflicts';
import { consolidationHandlers } from './consolidation';
import type { HandlerDeps, Handlers } from './deps';
import { digestsHandlers } from './digests';
import { discussionsHandlers } from './discussions';
import { githubHandlers } from './github';
import { createHelpers } from './helpers';
import { inboxHandlers } from './inbox';
import { investigationsHandlers } from './investigations';
import { issuesHandlers } from './issues';
import { mcpHandlers } from './mcp';
import { metricsHandlers } from './metrics';
import { modelsHandlers } from './models';
import { notesHandlers } from './notes';
import { oncallHandlers } from './oncall';
import { pipelinesHandlers } from './pipelines';
import { processesHandlers } from './processes';
import { profileHandlers } from './profile';
import { retentionHandlers } from './retention';
import { prsHandlers } from './prs';
import { reposHandlers } from './repos';
import { runbooksHandlers } from './runbooks';
import { settingsHandlers } from './settings';
import { setupHandlers } from './setup';
import { skillsHandlers } from './skills';
import { threadsHandlers } from './threads';
import { usageHandlers } from './usage';

export type { HandlerDeps, Handlers } from './deps';

/**
 * One handler per invoke channel, composed from one file per feature area (mirrors src/shared/ipc/).
 * Each area is checked against exactly its own channels; the `Handlers` return type fails when one is missing.
 */
export function createHandlers(d: HandlerDeps): Handlers {
  const h = createHelpers(d);
  return {
    ...accountsHandlers(d, h),
    ...agentsHandlers(d),
    ...appHandlers(d),
    ...auditHandlers(d),
    ...autonomyHandlers(d),
    ...brainHandlers(d),
    ...chatHandlers(d),
    ...commentReviewsHandlers(d, h),
    ...conflictsHandlers(d, h),
    ...consolidationHandlers(d),
    ...digestsHandlers(d),
    ...discussionsHandlers(d),
    ...githubHandlers(d),
    ...inboxHandlers(d),
    ...investigationsHandlers(d),
    ...issuesHandlers(d),
    ...mcpHandlers(d),
    ...metricsHandlers(d),
    ...modelsHandlers(d),
    ...notesHandlers(d),
    ...oncallHandlers(d),
    ...pipelinesHandlers(d),
    ...processesHandlers(d),
    ...profileHandlers(d),
    ...prsHandlers(d, h),
    ...reposHandlers(d),
    ...retentionHandlers(d),
    ...runbooksHandlers(d),
    ...settingsHandlers(d),
    ...setupHandlers(d, h),
    ...skillsHandlers(d),
    ...threadsHandlers(d),
    ...usageHandlers(d),
  };
}
