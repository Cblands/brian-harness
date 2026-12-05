import { dialog, nativeTheme, shell, type WebContents } from 'electron';
import type { Proposals } from '../autonomy/proposals';
import type { Brain } from '../brain';
import type { Consolidator } from '../brain/consolidation';
import type { Digests } from '../brain/digests';
import type { Orchestrator } from '../chat/orchestrator';
import type { Discussions } from '../discussions/discussions';
import type { GitHubWrites } from '../github/actions';
import type { GhClient } from '../github/client';
import type { ReviewThreads } from '../github/reviewThreads';
import type { Inbox } from '../inbox/inbox';
import { createHandlers } from '../ipc/handlers';
import { ipcConfirmations, POPOVER_CHANNELS } from '../ipc/policy';
import { registerIpc } from '../ipc/register';
import type { AppPage } from '../ipc/sender';
import type { Jobs } from '../jobs/jobs';
import type { McpClients } from '../mcp/client';
import type { PipelineEngine } from '../pipeline/engine';
import type { AccountsService } from '../providers/accounts';
import type { Confirm } from '../platform/confirm';
import type { ModelCatalog } from '../providers/catalog';
import type { SkillsService } from '../skills/service';
import type { ToolRegistry } from '../tools/registry';
import type { UsageSync } from '../usage/usageSync';
import type { AgentsWiring } from './agents';
import type { Core } from './context';
import type { GitHubWiring } from './github';
import type { OnCallWiring } from './oncall';
import type { SetupWiring } from './setup';
import type { MainWindowController } from './window';

/** Everything the IPC handlers reach, grouped by the stage that built it. */
export interface IpcDeps {
  core: Core;
  windows: MainWindowController;
  /** Hides the tray's popover. */
  hidePopover(): void;
  /** True for the tray popover's page. */
  isPopover(wc: WebContents): boolean;
  /** Where Brian's own page is loaded from; calls from any other page are refused. */
  page: AppPage;
  /** The main-process dialog for calls that need the user's yes. */
  confirm: Confirm;
  inbox: Inbox;
  accounts: AccountsService;
  usageSync: UsageSync;
  orchestrator: Orchestrator;
  jobs: Jobs;
  tools: ToolRegistry;
  mcp: McpClients;
  skills: SkillsService;
  catalog: ModelCatalog;
  brain: Brain;
  digests: Digests;
  consolidator: Consolidator;
  gh: GhClient;
  prs: GitHubWiring;
  proposals: Proposals;
  reviewThreads: ReviewThreads;
  githubWrites: GitHubWrites;
  rescheduleGitHub(): void;
  agents: AgentsWiring;
  pipeline: PipelineEngine;
  oncall: OnCallWiring;
  discussions: Discussions;
  setup: SetupWiring;
}

/** Assembles the handler deps (adding the dialogs, the theme switch and a few adapters) and registers every channel. */
export function wireIpc(d: IpcDeps): void {
  const { db, repos, registry, secrets, ctx, tracker, adminKeys, push, changed } = d.core;
  const { openMain } = d.windows;
  const {
    inbox,
    accounts,
    usageSync,
    orchestrator,
    jobs,
    tools,
    mcp,
    skills,
    catalog,
    brain,
    digests,
    consolidator,
    gh,
    proposals,
    reviewThreads,
    githubWrites,
    rescheduleGitHub,
    pipeline,
    discussions,
  } = d;
  const { github, repoDiscovery, reviewer, commentReviewer, conflictResolver } = d.prs;
  const { agentRunner, agentScheduler, agentsChanged } = d.agents;
  const { oncall, onCallMonitor, onCallWrites, oncallExtras, rescheduleOnCall, runbooks, investigator, fixerRef } = d.oncall;
  const { onboarding, onboardingDetect, requestReset, clearDataNow } = d.setup;

  registerIpc(
    createHandlers({
      brain,
      digests,
      consolidator,
      repos,
      registry,
      secrets,
      accounts,
      orchestrator,
      inbox,
      ctx,
      openMain,
      hidePopover: () => d.hidePopover(),
      db,
      tracker,
      usageSync,
      adminKeys,
      github,
      gh,
      reviewer,
      commentReviewer,
      conflictResolver,
      jobs,
      proposals,
      githubWrites,
      agentRunner,
      pipeline,
      agentScheduler,
      agentsChanged,
      tools,
      mcp,
      skills,
      catalog,
      pickFolder: async () => {
        const r = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
        return r.canceled ? null : (r.filePaths[0] ?? null);
      },
      inboxChanged: () => inbox.changed(),
      autonomyChanged: () => {
        push.send('autonomy:changed', undefined);
        // Turning auto-ack on tightens the poll interval (and polls now).
        rescheduleOnCall();
        changed('prs');
      },
      rescheduleGitHub,
      openPath: async (path) => {
        const err = await shell.openPath(path);
        if (err) throw new Error(err);
      },
      pickSavePath: async (defaultName) => {
        const r = await dialog.showSaveDialog({ defaultPath: defaultName, filters: [{ name: 'JSON', extensions: ['json'] }] });
        return r.canceled || !r.filePath ? null : r.filePath;
      },
      pickOpenPath: async () => {
        const r = await dialog.showOpenDialog({ properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
        return r.canceled ? null : (r.filePaths[0] ?? null);
      },
      oncall,
      onCallMonitor,
      onCallWrites,
      oncallExtras,
      onboarding,
      onboardingDetect,
      repoDiscovery,
      requestReset,
      clearData: clearDataNow,
      runbooks,
      investigator,
      discussions,
      reviewThreads,
      fixer: {
        plan: (id: string) => fixerRef.current!.plan(id, 'manual').fix,
        openPrs: (fixId: string, only: string[] | null) => fixerRef.current!.openPrs(fixId, only).fix,
      },
      pickFiles: async (filters) => {
        const r = await dialog.showOpenDialog({ properties: ['openFile', 'multiSelections'], filters });
        return r.canceled ? [] : r.filePaths;
      },
      setTheme: (theme) => {
        nativeTheme.themeSource = theme;
        push.send('theme:changed', theme);
      },
      changed,
    }),
    {
      policy: { popover: POPOVER_CHANNELS, confirmations: ipcConfirmations(repos), confirm: d.confirm },
      page: d.page,
      callerOf: (wc) => (d.windows.isMainWindow(wc) ? 'main' : d.isPopover(wc) ? 'popover' : null),
    },
  );
}
