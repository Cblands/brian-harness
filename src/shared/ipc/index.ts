import type { z } from 'zod';
import { accountsRequests, type AccountsPushes, type AccountsResponses } from './accounts';
import { agentsRequests, type AgentsPushes, type AgentsResponses } from './agents';
import { appRequests, type AppPushes, type AppResponses } from './app';
import { auditRequests, type AuditResponses } from './audit';
import { autonomyRequests, type AutonomyPushes, type AutonomyResponses } from './autonomy';
import { brainRequests, type BrainPushes, type BrainResponses } from './brain';
import { chatRequests, type ChatPushes, type ChatResponses } from './chat';
import { commentReviewsRequests, type CommentReviewsResponses } from './commentReviews';
import { conflictsRequests, type ConflictsResponses } from './conflicts';
import { consolidationRequests, type ConsolidationResponses } from './consolidation';
import { digestsRequests, type DigestsResponses } from './digests';
import { discussionsRequests, type DiscussionsPushes, type DiscussionsResponses } from './discussions';
import { githubRequests, type GithubResponses } from './github';
import { inboxRequests, type InboxPushes, type InboxResponses } from './inbox';
import { issuesRequests, type IssuesPushes, type IssuesResponses } from './issues';
import { investigationsRequests, type InvestigationsResponses } from './investigations';
import { mcpRequests, type McpPushes, type McpResponses } from './mcp';
import { metricsRequests, type MetricsResponses } from './metrics';
import { modelsRequests, type ModelsPushes, type ModelsResponses } from './models';
import { notesRequests, type NotesResponses } from './notes';
import { oncallRequests, type OncallPushes, type OncallResponses } from './oncall';
import { pipelinesRequests, type PipelinesPushes, type PipelinesResponses } from './pipelines';
import { processesRequests, type ProcessesPushes, type ProcessesResponses } from './processes';
import { profileRequests, type ProfileResponses } from './profile';
import { retentionRequests, type RetentionResponses } from './retention';
import { prsRequests, type PrsPushes, type PrsResponses } from './prs';
import { reposRequests, type ReposResponses } from './repos';
import { runbooksRequests, type RunbooksResponses } from './runbooks';
import { settingsRequests, type SettingsPushes, type SettingsResponses } from './settings';
import { setupRequests, type SetupResponses } from './setup';
import { skillsRequests, type SkillsPushes, type SkillsResponses } from './skills';
import { threadsRequests, type ThreadsResponses } from './threads';
import { usageRequests, type UsagePushes, type UsageResponses } from './usage';

/**
 * The IPC contract, composed from one file per feature area (src/main/ipc/handlers/ mirrors this folder).
 * Request schemas: every invoke payload is validated in main before the handler runs.
 */
export const requestSchemas = {
  ...accountsRequests,
  ...agentsRequests,
  ...appRequests,
  ...auditRequests,
  ...autonomyRequests,
  ...brainRequests,
  ...chatRequests,
  ...commentReviewsRequests,
  ...conflictsRequests,
  ...consolidationRequests,
  ...digestsRequests,
  ...discussionsRequests,
  ...githubRequests,
  ...inboxRequests,
  ...investigationsRequests,
  ...issuesRequests,
  ...mcpRequests,
  ...metricsRequests,
  ...modelsRequests,
  ...notesRequests,
  ...oncallRequests,
  ...pipelinesRequests,
  ...processesRequests,
  ...profileRequests,
  ...prsRequests,
  ...reposRequests,
  ...retentionRequests,
  ...runbooksRequests,
  ...settingsRequests,
  ...setupRequests,
  ...skillsRequests,
  ...threadsRequests,
  ...usageRequests,
} as const;

export type InvokeChannel = keyof typeof requestSchemas;
export type InvokeRequest<C extends InvokeChannel> = z.input<(typeof requestSchemas)[C]>;

export interface InvokeResponses
  extends
    AccountsResponses,
    AgentsResponses,
    AppResponses,
    AuditResponses,
    AutonomyResponses,
    BrainResponses,
    ChatResponses,
    CommentReviewsResponses,
    ConflictsResponses,
    ConsolidationResponses,
    DigestsResponses,
    DiscussionsResponses,
    GithubResponses,
    InboxResponses,
    InvestigationsResponses,
    IssuesResponses,
    McpResponses,
    MetricsResponses,
    ModelsResponses,
    NotesResponses,
    OncallResponses,
    PipelinesResponses,
    ProcessesResponses,
    ProfileResponses,
    PrsResponses,
    ReposResponses,
    RetentionResponses,
    RunbooksResponses,
    SettingsResponses,
    SetupResponses,
    SkillsResponses,
    ThreadsResponses,
    UsageResponses {}

export type InvokeResponse<C extends InvokeChannel> = InvokeResponses[C];

/**
 * Compile-time checks on the contract. `Area` fails when an area's
 * responses do not cover exactly the channels of its request schemas; `Distinct` fails, naming the
 * channel, when two areas declare the same one. A new area goes in all three lists of this file.
 * Nothing reads `_ContractChecks`: declaring it is what makes the compiler run the checks.
 */
type Area<S extends Record<keyof R, unknown>, R extends Record<keyof S, unknown>> = S;
type Overlap<T extends readonly unknown[], Seen = never> = T extends readonly [infer H, ...infer Rest]
  ? (keyof H & Seen) | Overlap<Rest, Seen | keyof H>
  : never;
type Distinct<T extends never> = T;
type _ContractChecks = Distinct<
  Overlap<
    [
      Area<typeof accountsRequests, AccountsResponses>,
      Area<typeof agentsRequests, AgentsResponses>,
      Area<typeof appRequests, AppResponses>,
      Area<typeof auditRequests, AuditResponses>,
      Area<typeof autonomyRequests, AutonomyResponses>,
      Area<typeof brainRequests, BrainResponses>,
      Area<typeof chatRequests, ChatResponses>,
      Area<typeof commentReviewsRequests, CommentReviewsResponses>,
      Area<typeof conflictsRequests, ConflictsResponses>,
      Area<typeof consolidationRequests, ConsolidationResponses>,
      Area<typeof digestsRequests, DigestsResponses>,
      Area<typeof discussionsRequests, DiscussionsResponses>,
      Area<typeof githubRequests, GithubResponses>,
      Area<typeof inboxRequests, InboxResponses>,
      Area<typeof investigationsRequests, InvestigationsResponses>,
      Area<typeof issuesRequests, IssuesResponses>,
      Area<typeof mcpRequests, McpResponses>,
      Area<typeof metricsRequests, MetricsResponses>,
      Area<typeof modelsRequests, ModelsResponses>,
      Area<typeof notesRequests, NotesResponses>,
      Area<typeof oncallRequests, OncallResponses>,
      Area<typeof pipelinesRequests, PipelinesResponses>,
      Area<typeof processesRequests, ProcessesResponses>,
      Area<typeof profileRequests, ProfileResponses>,
      Area<typeof prsRequests, PrsResponses>,
      Area<typeof reposRequests, ReposResponses>,
      Area<typeof retentionRequests, RetentionResponses>,
      Area<typeof runbooksRequests, RunbooksResponses>,
      Area<typeof settingsRequests, SettingsResponses>,
      Area<typeof setupRequests, SetupResponses>,
      Area<typeof skillsRequests, SkillsResponses>,
      Area<typeof threadsRequests, ThreadsResponses>,
      Area<typeof usageRequests, UsageResponses>,
    ]
  >
>;

/** Main → renderer push channels. */
export interface PushPayloads
  extends
    AccountsPushes,
    AgentsPushes,
    AppPushes,
    AutonomyPushes,
    BrainPushes,
    ChatPushes,
    DiscussionsPushes,
    InboxPushes,
    IssuesPushes,
    McpPushes,
    ModelsPushes,
    OncallPushes,
    PipelinesPushes,
    ProcessesPushes,
    PrsPushes,
    SettingsPushes,
    SkillsPushes,
    UsagePushes {}

export type PushChannel = keyof PushPayloads;

/** Wire envelope so renderer receives errors as values, not opaque Electron rejections. */
export type InvokeResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface HarnessBridge {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: undefined extends InvokeRequest<C> ? [InvokeRequest<C>?] : [InvokeRequest<C>]
  ): Promise<InvokeResponse<C>>;
  on<C extends PushChannel>(channel: C, listener: (payload: PushPayloads[C]) => void): () => void;
}
