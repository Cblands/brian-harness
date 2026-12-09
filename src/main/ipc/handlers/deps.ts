import type { z } from 'zod';
import type { InvokeChannel, InvokeResponse, requestSchemas } from '@shared/ipc';
import type { AlertFix, OnCallStatus } from '@shared/oncall';
import type { OnboardingDetect } from '@shared/onboarding';
import type { ClearKind, ClearResult } from '@shared/reset';
import type { NavTarget, ThemePref } from '@shared/types';
import type { AgentRunner } from '../../agents/runner';
import type { AgentScheduler } from '../../agents/scheduler';
import type { Proposals } from '../../autonomy/proposals';
import type { BackendRegistry } from '../../backends/registry';
import type { BackendContext } from '../../backends/types';
import type { Brain } from '../../brain';
import type { Consolidator } from '../../brain/consolidation';
import type { Digests } from '../../brain/digests';
import type { Orchestrator } from '../../chat/orchestrator';
import type { RepoDiscovery } from '../../code/repoDiscovery';
import type { DB } from '../../db/db';
import type { Repos } from '../../db/repos/index';
import type { Discussions } from '../../discussions/discussions';
import type { GitHubWrites } from '../../github/actions';
import type { GhClient } from '../../github/client';
import type { CommentReviewer } from '../../github/commentReviews';
import type { ConflictResolver } from '../../github/conflicts';
import type { GitHubPrMonitor } from '../../github/monitor';
import type { ReviewThreads } from '../../github/reviewThreads';
import type { PrReviewer } from '../../github/reviews';
import type { Inbox } from '../../inbox/inbox';
import type { IssueWorker } from '../../issues/issueWorker';
import type { Jobs } from '../../jobs/jobs';
import type { McpClients } from '../../mcp/client';
import type { Tracker } from '../../metrics/metrics';
import type { OnCallWrites } from '../../oncall/actions';
import type { Investigator } from '../../oncall/investigator';
import type { OnCallMonitor } from '../../oncall/monitor';
import type { OnCall } from '../../oncall/oncall';
import type { Runbooks } from '../../oncall/runbooks';
import type { PipelineEngine } from '../../pipeline/engine';
import type { AccountsService } from '../../providers/accounts';
import type { ModelCatalog } from '../../providers/catalog';
import type { KeychainSecrets } from '../../providers/secrets';
import type { Confirm } from '../../platform/confirm';
import type { Retention } from '../../retention/retention';
import type { Onboarding } from '../../setup/onboarding';
import type { SkillsService } from '../../skills/service';
import type { ToolRegistry } from '../../tools/registry';
import type { AdminKeys, UsageSync } from '../../usage/usageSync';

export interface HandlerDeps {
  /** Retrieval and digests. */
  brain: Brain;
  digests: Digests;
  consolidator: Consolidator;
  repos: Repos;
  registry: BackendRegistry;
  secrets: KeychainSecrets;
  accounts: AccountsService;
  orchestrator: Orchestrator;
  inbox: Inbox;
  ctx: BackendContext;
  openMain(target?: NavTarget): void;
  hidePopover(): void;
  setTheme(theme: ThemePref): void;
  changed(what: 'accounts' | 'conversations' | 'usage' | 'providers' | 'models' | 'prs'): void;
  db: DB;
  tracker: Tracker;
  usageSync: UsageSync;
  retention: Retention;
  github: GitHubPrMonitor;
  gh: GhClient;
  reviewer: PrReviewer;
  commentReviewer: CommentReviewer;
  conflictResolver: ConflictResolver;
  jobs: Jobs;
  proposals: Proposals;
  githubWrites: GitHubWrites;
  agentRunner: AgentRunner;
  pipeline: PipelineEngine;
  agentScheduler: AgentScheduler;
  agentsChanged(): void;
  tools: ToolRegistry;
  mcp: McpClients;
  catalog: ModelCatalog;
  skills: SkillsService;
  pickFolder(): Promise<string | null>;
  inboxChanged(): void;
  autonomyChanged(): void;
  rescheduleGitHub(): void;
  adminKeys: AdminKeys;
  openPath(path: string): Promise<void>;
  /** Shows a file in Finder without opening it. */
  revealPath(path: string): void;
  /** File dialogs; resolve null when cancelled. */
  pickSavePath(defaultName: string): Promise<string | null>;
  pickOpenPath(): Promise<string | null>;
  /** Asks in the main process's own dialog, for a question that depends on what a handler has read (a config file's changes). */
  confirm: Confirm;
  /** On-call. */
  oncall: OnCall;
  onCallMonitor: OnCallMonitor;
  onCallWrites: OnCallWrites;
  runbooks: Runbooks;
  investigator: Investigator;
  reviewThreads: ReviewThreads;
  discussions: Pick<Discussions, 'open' | 'find' | 'forConversation' | 'updateFindings' | 'beforeTurn'>;
  fixer: { plan(alertId: string): AlertFix; openPrs(fixId: string, only: string[] | null): AlertFix };
  /** Code work that starts from a GitHub issue. */
  issues: IssueWorker;
  pickFiles(filters: { name: string; extensions: string[] }[]): Promise<string[]>;
  /** Danger zone: marker + restart, and the lighter clears with their side effects. */
  requestReset(): void;
  clearData(what: ClearKind): ClearResult;
  /** Settings › Repos fills itself (PR activity, team repos, clones). */
  repoDiscovery: RepoDiscovery;
  /** Onboarding wizard. */
  onboarding: Onboarding;
  onboardingDetect(): Promise<OnboardingDetect>;
  oncallExtras: { awsProfiles(): string[]; checkSources(): Promise<OnCallStatus>; awsLogin(profile: string): Promise<void>; changed(): void };
}

type Req<C extends InvokeChannel> = z.output<(typeof requestSchemas)[C]>;
export type Handlers = { [C in InvokeChannel]: (req: Req<C>) => InvokeResponse<C> | Promise<InvokeResponse<C>> };

/** The handlers one area file must provide: exactly the channels of its request schemas (`<area>Requests` in @shared/ipc/<area>). */
export type AreaHandlers<S extends object> = Pick<Handlers, Extract<keyof S, InvokeChannel>>;
