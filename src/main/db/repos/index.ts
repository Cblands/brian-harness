import type { DB } from '../db';
import { Autonomy } from '../../autonomy/autonomy';
import { createProposalsRepo } from './proposals';
import { createAgentsRepo } from './agents';
import { createMcpRepo } from './mcp';
import { createSkillsRepo } from './skills';
import { createPipelinesRepo } from './pipelines';
import { createProfileRepo } from './profile';
import { createRetentionRepo } from './retention';
import { createOnCallRepo } from './oncall';
import { createRunbooksRepo } from './runbooks';
import { createIssueWorkRepo } from './issueWork';
import { createReviewThreadsRepo } from './reviewThreads';
import { createProvidersRepo } from './providers';
import { createAccountsRepo } from './accounts';
import { createPersonasRepo } from './personas';
import { createConversationsRepo } from './conversations';
import { createUsageRepo } from './usage';
import { createPrsRepo } from './prs';
import { createPrReviewsRepo } from './prReviews';
import { createCommentReviewsRepo } from './commentReviews';
import { createConflictsRepo } from './conflicts';
import { createProcessesRepo } from './processes';
import { createAuditRepo } from './audit';
import { createBrainNotesRepo } from './brainNotes';
import { createNotificationsRepo } from './notifications';
import { createSettingsRepo } from './settings';
import { createSearchRepo } from './search';

export { messageBodyText } from './conversations';
export { toFtsQuery } from './search';
export type { NotificationRow } from './notifications';
export type { PrActivity } from './prs';

export function createRepos(db: DB) {
  const { providers, models } = createProvidersRepo(db);
  const { accounts, secrets, rateLimits, adminSecrets } = createAccountsRepo(db);
  const { personas } = createPersonasRepo(db);
  const { conversations, messages } = createConversationsRepo(db);
  const { usage, usageSync } = createUsageRepo(db);
  const { prs } = createPrsRepo(db);
  const { prReviews } = createPrReviewsRepo(db);
  const { commentReviews } = createCommentReviewsRepo(db);
  const { conflicts } = createConflictsRepo(db);
  const { processes } = createProcessesRepo(db);
  const { audit } = createAuditRepo(db);
  const { brainNotes } = createBrainNotesRepo(db);
  const { notifications, mutes } = createNotificationsRepo(db);
  const { settings } = createSettingsRepo(db);
  const { search } = createSearchRepo(db);

  return {
    autonomy: new Autonomy(db),
    proposals: createProposalsRepo(db),
    ...createAgentsRepo(db),
    ...createMcpRepo(db),
    ...createSkillsRepo(db),
    ...createPipelinesRepo(db),
    ...createProfileRepo(db),
    ...createRetentionRepo(db),
    ...createOnCallRepo(db),
    ...createIssueWorkRepo(db),
    ...createRunbooksRepo(db),
    ...createReviewThreadsRepo(db),
    providers,
    accounts,
    secrets,
    adminSecrets,
    models,
    personas,
    conversations,
    messages,
    usage,
    rateLimits,
    usageSync,
    prs,
    prReviews,
    commentReviews,
    conflicts,
    processes,
    audit,
    brainNotes,
    notifications,
    mutes,
    settings,
    search,
    /** Runs `fn` in one transaction: its writes are committed together, or not at all if it throws. `fn` must not await. */
    transaction: <T>(fn: () => T): T => db.transaction(fn)(),
  };
}

export type Repos = ReturnType<typeof createRepos>;
