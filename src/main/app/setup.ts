import { app } from 'electron';
import { testEnv } from '../platform/testMode';
import { ONCALL_SYSTEM_NAME } from '@shared/oncall';
import type { AgentScheduler } from '../agents/scheduler';
import type { CheapModel } from '../brain/cheap';
import type { Orchestrator } from '../chat/orchestrator';
import type { GitHubPrMonitor } from '../github/monitor';
import type { Inbox } from '../inbox/inbox';
import { readQuietHours } from '../inbox/notifications';
import type { Jobs } from '../jobs/jobs';
import type { McpBridge } from '../mcp/bridge';
import type { McpClients } from '../mcp/client';
import { listAwsProfileDetails } from '../oncall/logs/cloudwatch';
import type { OnCallMonitor } from '../oncall/monitor';
import type { MonitorScheduler } from '../platform/monitors';
import { resolveShellPath, which } from '../platform/shellEnv';
import type { AccountsService } from '../providers/accounts';
import { clearData } from '../setup/clears';
import { Onboarding, connectedSummary } from '../setup/onboarding';
import { writeResetMarker } from '../setup/reset';
import type { Core } from './context';

/** The onboarding wizard. */
function wireOnboarding(d: { core: Core; github: GitHubPrMonitor; onCallMonitor: OnCallMonitor; cheap: CheapModel }) {
  const { repos, tracker } = d.core;
  const { github, onCallMonitor, cheap } = d;

  const onboarding = new Onboarding({
    repos,
    tracker,
    firstRunPending: () => !repos.settings.get('first_run_choice') && repos.accounts.list().length === 0,
    // Smoke phases that aren't about setup start on the Inbox (test builds only).
    autoOpenDisabled: testEnv('BRIAN_ONBOARDING') === 'skip',
    connected: () => {
      const s = onCallMonitor.settings();
      const gs = github.status();
      return connectedSummary({
        repos,
        ghLogin: gs.loggedIn ? gs.login : null,
        oncall: { connected: s.enabled && s.connected, system: ONCALL_SYSTEM_NAME[s.connection], awsEnvs: s.aws.length, newRelicKey: s.newRelic.hasKey },
        quietHours: readQuietHours(repos),
      });
    },
    complete: (account, modelId, input) => cheap.completeOn(account, modelId, input),
  });
  const onboardingDetect = async () => {
    const path = await resolveShellPath();
    const [claude, codex, ghBin, aws] = await Promise.all(['claude', 'codex', 'gh', 'aws'].map((c) => which(c, path)));
    return {
      claude: claude ?? null,
      codex: codex ?? null,
      gh: testEnv('BRIAN_GH_BIN') || (ghBin ?? null),
      aws: aws ?? null,
      awsProfiles: listAwsProfileDetails(),
    };
  };

  return { onboarding, onboardingDetect };
}

/** Settings › danger zone: the full reset and the lighter clears with their side effects. */
function wireReset(d: {
  core: Core;
  /** Windows stop hiding on close from here on. */
  setQuitting(): void;
  agentScheduler: AgentScheduler;
  monitors: MonitorScheduler;
  jobs: Jobs;
  orchestrator: Orchestrator;
  mcpBridge: McpBridge;
  mcp: McpClients;
  accounts: AccountsService;
  inbox: Inbox;
  oncallChanged(): void;
}) {
  const { db, repos, userDataDir, procs, secrets, adminKeys, push, changed } = d.core;
  const { agentScheduler, monitors, jobs, orchestrator, mcpBridge, mcp, accounts, inbox, oncallChanged } = d;

  /** Settings › Reset Brian completely: marker, stop everything, restart into an emptied folder. */
  const requestReset = () => {
    writeResetMarker(userDataDir);
    d.setQuitting();
    // After the IPC answer goes out.
    setTimeout(() => {
      void (async () => {
        agentScheduler.stop();
        monitors.stopAll();
        jobs.cancelAll();
        orchestrator.abortAll();
        mcpBridge.stop();
        await mcp.stopAll().catch(() => {});
        await procs.killAll();
        try {
          db.close();
        } catch {
          /* already closed */
        }
        // The smoke relaunches the app itself (Playwright can't follow app.relaunch).
        if (testEnv('BRIAN_NO_RELAUNCH') !== '1') app.relaunch();
        app.exit(0);
      })();
    }, 150);
  };
  const clearDataNow = (what: Parameters<typeof clearData>[2]) => {
    if (what === 'chats' && orchestrator.activeTurns().length) throw new Error('Stop the running chat turns first');
    const result = clearData(db, repos, what);
    if (what === 'credentials') {
      secrets.forgetAll();
      adminKeys.forgetAll();
      // Subscription logins Brian made are credentials too: signed out and removed in the background.
      void accounts.removeAllLogins().catch(() => {});
      void mcp.stopAll().catch(() => {});
      changed('accounts');
      oncallChanged();
    }
    if (what === 'brain') push.send('brain:changed', undefined);
    if (what === 'chats') changed('conversations');
    inbox.changed(true);
    return result;
  };

  return { requestReset, clearDataNow };
}

/** Setup: onboarding, then reset and clears. */
export function wireSetup(d: Parameters<typeof wireOnboarding>[0] & Parameters<typeof wireReset>[0]) {
  const { onboarding, onboardingDetect } = wireOnboarding(d);
  const { requestReset, clearDataNow } = wireReset(d);

  return { onboarding, onboardingDetect, requestReset, clearDataNow };
}

export type SetupWiring = ReturnType<typeof wireSetup>;
