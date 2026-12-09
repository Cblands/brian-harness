import { join } from 'node:path';
import { devRendererUrl, testing } from './platform/testMode';
import { app } from 'electron';
import { EventBus } from './agents/events';
import type { Proposals } from './autonomy/proposals';
import type { Brain } from './brain';
import type { Discussions } from './discussions/discussions';
import { GhClient } from './github/client';
import type { ReviewThreads } from './github/reviewThreads';
import type { Investigator } from './oncall/investigator';
import type { IssueWorker } from './issues/issueWorker';
import type { PipelineEngine } from './pipeline/engine';
import { MonitorScheduler } from './platform/monitors';
import { ProcessRegistry } from './platform/procs';
import { resolveShellPath } from './platform/shellEnv';
import { applyPendingReset } from './setup/reset';
import { seedBuiltinAgents, wireAgents } from './app/agents';
import { registerAppScheme, serveAppPage } from './app/appProtocol';
import { scheduleProposalExpiry, wireProposals } from './app/autonomy';
import { wireBrain, wireBriefs, wireConsolidation, wireDigests } from './app/brain';
import { wireAccounts, wireModelCatalog, wireOrchestrator } from './app/chat';
import type { Ref } from './app/context';
import { wireCore } from './app/core';
import { wireDiscussions } from './app/discussions';
import { wireGitHub, wireGitHubPolling, wireGitHubWrites } from './app/github';
import { hardenBrowser } from './app/hardening';
import { wireInbox } from './app/inbox';
import { wireIpc } from './app/ipc';
import { wireIssues } from './app/issues';
import { wireJobs } from './app/jobs';
import { wireShutdown } from './app/lifecycle';
import { wireAgentTools, wireMcpBridge, wireMcpClients } from './app/mcp';
import { wireOnCall } from './app/oncall';
import { wirePipelineTools, wirePipelines, wireWorktreeAgent } from './app/pipelines';
import { wireRetention } from './app/retention';
import { wireReviewThreads } from './app/reviewThreads';
import { wireSetup } from './app/setup';
import { wireSkills } from './app/skills';
import { installTestHooks } from './app/testHooks';
import { wireBuiltinTools, wireToolRegistry } from './app/tools';
import { HarnessTray, rendererPaths } from './app/tray';
import { mainWindowController } from './app/window';
import { createConfirm } from './app/confirm';
import { createDialogs } from './app/dialogs';

const paths = rendererPaths(__dirname);
const rendererUrl = devRendererUrl();
const procs = new ProcessRegistry();
let quitting = false;

// One data folder for dev and the packaged app (whose display name differs). Override with
// BRIAN_USER_DATA=/tmp/x for smoke tests and experiments.
app.setPath('userData', process.env.BRIAN_USER_DATA || join(app.getPath('appData'), 'Brian'));

// The built page is served at app://brian/ (not file://); the scheme has to be declared before the app is ready.
registerAppScheme();

if (!app.requestSingleInstanceLock()) app.quit();
// A reset requested in Settings empties Brian's own data folder now, before anything opens it.
else
  applyPendingReset({
    userDataDir: app.getPath('userData'),
    appDataDir: app.getPath('appData'),
    overrideDir: process.env.BRIAN_USER_DATA || null,
    log: (l) => process.stderr.write(`${l}\n`),
  });

// The composition root. Each wire* call (src/main/app/) builds one feature's services and returns
// what later stages need. The order of the calls is the order the services have always been built,
// started and scheduled in: keep it when adding a stage.
app.whenReady().then(() => {
  serveAppPage(paths.rendererDir);
  hardenBrowser({ rendererUrl });

  // ---- Core, inbox, chat ----
  const core = wireCore({ procs });
  const windows = mainWindowController({ paths, rendererUrl, push: core.push, hidePopover: () => tray.hidePopover(), isQuitting: () => quitting });
  // The window is made as soon as the theme is known (wireCore sets it), so that its process starts
  // while the services below are built. Its page cannot run before they are: this function does
  // not yield, and the page's files and its IPC calls are both answered by this thread.
  windows.create();
  // Packaged builds get the crane from the bundle's .icns; dev runs borrow the source PNG.
  if (!app.isPackaged) app.dock?.setIcon(join(__dirname, '../../build/icon.png'));
  // Questions only the main process asks: approvals of writes and the calls a page must not make on its own word.
  const confirms = createConfirm({ focusedMain: () => windows.focusedMain() });
  const dialogs = createDialogs();
  // The tray exists before any service that can change the inbox count: startup itself changes it
  // (a proposal that expired while Brian was closed), and the count is written to the tray title.
  const tray = new HarnessTray({
    preload: paths.preload,
    push: core.push,
    rendererUrl,
    openMain: () => windows.openMain(),
    quit: () => app.quit(),
  });
  // The inbox and proposals need each other (rows list proposals; proposals recount the inbox).
  const proposalsRef: Ref<Proposals> = { current: null };
  // Pipelines need the proposals queue, and proposals tell pipelines when a push is decided.
  const pipelineRef: Ref<PipelineEngine> = { current: null };
  const issueWorkerRef: Ref<IssueWorker> = { current: null };
  const { inbox, notifier } = wireInbox({ core, proposalsRef, pipelineRef, openMain: windows.openMain, setTrayCount: (count) => tray.setCount(count) });
  const { accounts, usageSync } = wireAccounts({ core });
  const tools = wireToolRegistry({ core });
  const mcpBridge = wireMcpBridge({ core, tools });
  const agentTools = wireAgentTools({ mcpBridge });
  const skills = wireSkills({ core });
  // The brain needs the jobs queue, made after the orchestrator; turns reach it through this ref.
  const brainRef: Ref<Brain> = { current: null };
  const orchestrator = wireOrchestrator({ core, brainRef, tools, mcpBridge, skills, notifier, usageSync });
  const jobs = wireJobs({ core });
  const { brain, brainBackground, cheap, episodes, exemplars, brainBackfillTimer } = wireBrain({ core, brainRef, jobs, orchestrator });

  // ---- GitHub, proposals, tools ----
  const gh = new GhClient(resolveShellPath);
  // Monitors publish what they see here; agents and pipelines subscribe.
  const bus = new EventBus();
  // Review follow-up is created after the proposals it writes through; the reviewer reaches it by ref.
  const threadsRef: Ref<ReviewThreads> = { current: null };
  const prs = wireGitHub({ core, gh, bus, notifier, exemplars, orchestrator, jobs, pipelineRef, threadsRef, agentTools: agentTools.open });
  const proposals = wireProposals({ core, jobs, notifier, inbox, proposalsRef, pipelineRef, issueWorkerRef, confirm: confirms.confirm });
  const { reviewThreads, threadCheckouts } = wireReviewThreads({ core, gh, proposals, jobs, orchestrator, exemplars, episodes, inbox, threadsRef });
  const githubWrites = wireGitHubWrites({ core, prs, proposals, reviewThreads, pipelineRef });
  wireBuiltinTools({ core, tools, proposals, gh, brain });
  const { digests, digestTimer, digestFirst } = wireDigests({ core, cheap, jobs, brainBackground });
  const worktreeAgent = wireWorktreeAgent({ core, gh, orchestrator, agentTools: agentTools.open });
  // The repo tools are registered before discussions exist; they find a discussion's checkout by ref.
  const discussionsRef: Ref<Discussions> = { current: null };
  wirePipelineTools({ tools, worktreeAgent, threadCheckouts, agentCheckouts: agentTools.checkouts, discussionsRef, pipelineRef });
  const mcp = wireMcpClients({ core, tools, notifier, inbox });
  const expiryTimer = scheduleProposalExpiry({ proposals });

  // ---- Agents, pipelines ----
  seedBuiltinAgents({ core, brainBackground });
  const consolidator = wireConsolidation({ core, cheap });
  // On-call is wired after agents; the investigate-alerts agent reaches the investigator by ref.
  const investigatorRef: Ref<Investigator> = { current: null };
  const briefs = wireBriefs({ core, digests, inbox, notifier });
  const agents = wireAgents({ core, bus, orchestrator, jobs, inbox, episodes, briefs, consolidator, reviewer: prs.reviewer, investigatorRef });
  const pipeline = wirePipelines({
    core,
    gh,
    bus,
    orchestrator,
    worktreeAgent,
    commentReviewer: prs.commentReviewer,
    prActions: prs.prActions,
    github: prs.github,
    proposals,
    jobs,
    notifier,
    inbox,
    episodes,
    pipelineRef,
  });
  const monitors = new MonitorScheduler();
  const { rescheduleGitHub, clearThreadsTimer } = wireGitHubPolling({ core, monitors, github: prs.github, reviewThreads });

  // ---- On-call, discussions, setup ----
  const oncall = wireOnCall({
    core,
    gh,
    bus,
    monitors,
    tools,
    proposals,
    notifier,
    inbox,
    orchestrator,
    jobs,
    digests,
    episodes,
    worktreeAgent,
    investigatorRef,
  });
  const { discussions, discussionSweep } = wireDiscussions({
    core,
    gh,
    orchestrator,
    reviewer: prs.reviewer,
    commentReviewer: prs.commentReviewer,
    reviewThreads,
    investigator: oncall.investigator,
    fixerRef: oncall.fixerRef,
    worktreeAgent,
    runbooks: oncall.runbooks,
    onCallMonitor: oncall.onCallMonitor,
    discussionsRef,
  });
  const issues = wireIssues({ core, gh, worktreeAgent, jobs, proposals, notifier, inbox, github: prs.github, issueWorkerRef });
  const catalog = wireModelCatalog({ core, notifier });
  const retention = wireRetention({ core });
  const setup = wireSetup({
    core,
    github: prs.github,
    onCallMonitor: oncall.onCallMonitor,
    cheap,
    setQuitting: () => (quitting = true),
    agentScheduler: agents.agentScheduler,
    monitors,
    jobs,
    orchestrator,
    mcpBridge,
    mcp,
    accounts,
    inbox,
    oncallChanged: oncall.oncallChanged,
  });

  // ---- IPC ----
  wireIpc({
    core,
    windows,
    hidePopover: () => tray.hidePopover(),
    isPopover: (wc) => tray.isPopover(wc),
    page: { rendererUrl },
    confirm: confirms.confirm,
    dialogs,
    inbox,
    accounts,
    usageSync,
    retention,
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
    prs,
    proposals,
    reviewThreads,
    githubWrites,
    rescheduleGitHub,
    agents,
    pipeline,
    oncall,
    issues,
    discussions,
    setup,
  });

  inbox.changed(true);
  usageSync.schedule();
  rescheduleGitHub();
  oncall.rescheduleOnCall();
  // Hourly check; it refreshes only when models_refresh_days have passed (first run shortly after start).
  setTimeout(() => monitors.schedule(catalog, 60), 30_000);

  // The literal is tested here, not behind a function, so a release build has no call and the bundler leaves the hooks' file out.
  if (!__BRIAN_RELEASE__ && testing()) installTestHooks({ core, tray, notifier, bus, paths, confirms, dialogs });

  // ---- Lifecycle ----
  app.on('activate', () => windows.openMain());
  app.on('second-instance', () => windows.openMain());
  wireShutdown({
    core,
    setQuitting: () => (quitting = true),
    usageSync,
    retention,
    expiryTimer,
    discussionSweep,
    brainBackfillTimer,
    digestTimer,
    digestFirst,
    clearThreadsTimer,
    discussions,
    agentScheduler: agents.agentScheduler,
    pipeline,
    mcpBridge,
    mcp,
    monitors,
    jobs,
    orchestrator,
  });
});

// Stay alive in the menu bar when every window is closed (macOS convention).
app.on('window-all-closed', () => {
  /* no-op */
});

process.on('exit', () => procs.killAllSync());
