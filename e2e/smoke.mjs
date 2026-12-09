// End-to-end smoke suite against the built app (run `npm run build` first, or use `npm run smoke`).
//
//   node e2e/smoke.mjs <outDir> [flags] [--app "/path/Brian.app/Contents/MacOS/Brian"]
//
// Every launch uses a throwaway profile under <outDir> (BRIAN_USER_DATA), so real app data is
// untouched, and no API keys are stored (safeStorage would touch the Keychain). Models are played
// by the local mock provider and outside services by the fakes in e2e/fakes/, unless --live or
// --github is given. docs/testing.md describes the flags and what each one needs.
//
// The checks live in e2e/areas/, one file per feature. This file only decides the order: the
// default areas first (left out with --only), then one block per flag. Areas inside a withApp()
// block share one launched app, in the order written; what a later area needs from an earlier
// one is passed on by name.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { agents } from './areas/agents.mjs';
import { brain } from './areas/brain.mjs';
import { commentReviews } from './areas/comment-reviews.mjs';
import { configExport, configImport } from './areas/config-export-import.mjs';
import { conflicts } from './areas/conflicts.mjs';
import { investigationDiscussion, prReviewDiscussion } from './areas/discussions.mjs';
import { firstRun } from './areas/first-run.mjs';
import { github } from './areas/github.mjs';
import { hostileContent } from './areas/hostile-content.mjs';
import { liveChat } from './areas/live.mjs';
import { metrics } from './areas/metrics.mjs';
import { modelCatalogue, writeTestPriceBundle } from './areas/model-catalogue.mjs';
import { firstAlerts, offCallAndAutoAck } from './areas/on-call-alerts.mjs';
import { burstAndStorm, reopenedIncident } from './areas/on-call-incidents.mjs';
import { issues } from './areas/issues.mjs';
import { oncallLive } from './areas/on-call-live.mjs';
import { oncallProviders } from './areas/on-call-providers.mjs';
import { alertDrawer, expiredLoginAndSettings } from './areas/on-call-view.mjs';
import { onboarding } from './areas/onboarding.mjs';
import { pipelines } from './areas/pipelines.mjs';
import { popover } from './areas/popover.mjs';
import { inboxTiers, mergedPr, prEvents } from './areas/pr-inbox.mjs';
import { providersAndModels } from './areas/providers-and-models.mjs';
import { failedRefresh, githubSettingsAndPrList, mergeAndClose, reviewersChip } from './areas/pull-requests.mjs';
import { reset } from './areas/reset.mjs';
import { reviewFollowUp } from './areas/review-follow-up.mjs';
import { draftAndPostReview, failedReview, largeDiffReview } from './areas/reviews.mjs';
import { settingsPages } from './areas/settings.mjs';
import { skills } from './areas/skills.mjs';
import { expiredProposalAtStartup } from './areas/startup.mjs';
import { chatTools, mcpServers } from './areas/tools-and-mcp.mjs';
import { usageSync } from './areas/usage-sync.mjs';
import { startFakeOAuthMcp } from './fakes/fake-mcp-oauth.mjs';
import { startFakeOpenAI } from './fakes/fake-openai.mjs';
import { startMockProvider } from './fakes/mock-provider.mjs';
import { createLauncher, withApp } from './lib/app.mjs';
import { summary } from './lib/check.mjs';
import { createGitHubWorld } from './lib/github-world.mjs';
import { startOncallWorld } from './lib/oncall-world.mjs';

const outDir = resolve(process.argv[2] ?? 'out-smoke');
const has = (flag) => process.argv.includes(flag);
const flags = {
  // Real model turns on the CLIs' existing default logins (~/.claude, ~/.codex), added to whichever areas run.
  live: has('--live'),
  // The PRs tab against the real gh login. Team and teammate come from the environment
  // (BRIAN_SMOKE_GH_TEAM=org/slug, BRIAN_SMOKE_GH_TEAMMATE=login) so nothing personal is committed.
  github: has('--github'),
  // PR events, reviews, conflicts and merges against e2e/fakes/fake-gh.mjs.
  ghEvents: has('--gh-events'),
  // An agent on a literal `* * * * *` schedule (3 runs ≈ 3 minutes), on top of the every-2-seconds one.
  agentMinutes: has('--agent-minutes'),
  // PR pipelines against the fake gh and a local git origin; also run by --gh-events.
  pipeline: has('--pipeline') || has('--gh-events'),
  // On-call against e2e/fakes/fake-opsgenie.mjs, fake-aws.mjs and fake-newrelic.mjs.
  oncall: has('--oncall'),
  // Code work from a GitHub issue, against the fake gh, a local git origin and a scripted Claude Code.
  issues: has('--issues'),
  // The whole setup wizard: skips, resuming after a quit, and its model, GitHub and logs tests.
  onboarding: has('--onboarding'),
  // Full reset in its own profile: the dialogs, the restart into an emptied folder, a foreign marker refused.
  reset: has('--reset'),
  // Hostile content: a pull request, an alert, an MCP server and config files written by an attacker, read by a model that obeys them.
  hostile: has('--hostile'),
  // Skip the default suite and run only the areas the other flags name.
  only: has('--only'),
};
// --app: run against a packaged app binary instead of out/main/index.js.
const appArg = process.argv.indexOf('--app');
const executablePath = appArg > 0 ? process.argv[appArg + 1] : undefined;
mkdirSync(outDir, { recursive: true });

const mock = await startMockProvider();
const launch = createLauncher({ outDir, executablePath });
// `profile` is the main profile folder, wiped and reused by several areas; the settings export
// written by one launch is imported by the next.
const profile = join(outDir, 'profile');
const ctx = { outDir, flags, mock, launch, profile, exportPath: join(outDir, 'exported-config.json') };

// ---- The default suite ----
if (!flags.only) {
  await withApp('first run and core UI', await launch(profile, { wipe: true, onboarding: true }), async (h) => {
    const c = { ...ctx, ...h };
    await firstRun(c);
    await providersAndModels(c);
    await settingsPages(c);
    if (flags.live) await liveChat(c);
    await configExport(c);
    await popover(c);
  });
  await configImport(ctx);
  await withApp('metrics and usage sync', await launch(profile, { wipe: true }), async (h) => {
    const c = { ...ctx, ...h };
    await metrics(c);
    await usageSync(c);
  });
  await brain(ctx);
  await expiredProposalAtStartup(ctx);
  {
    // Chat tools, MCP servers, skills, the model catalogue and agents share one profile and one mock account.
    const fakeOAuth = await startFakeOAuthMcp();
    const fakeOpenAI = await startFakeOpenAI({ models: ['fake-listed', 'fake-new-model'] });
    const env = { BRIAN_OAUTH_AUTOAPPROVE: '1', BRIAN_PRICES_BUNDLE: writeTestPriceBundle(outDir) };
    await withApp('tools, skills and agents', await launch(join(outDir, 'profile-agents'), { wipe: true, env }), async (h) => {
      await h.invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: mock.base });
      await h.invoke('models:create', {
        provider: 'mockai',
        id: 'mock-large',
        displayName: 'Mock Large',
        inPrice: 1,
        outPrice: 1,
        cacheReadPrice: null,
        cacheWritePrice: null,
        contextWindow: null,
      });
      const acct = await h.invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'Mock' });
      const c = { ...ctx, ...h, acct };
      await chatTools(c);
      await mcpServers({ ...c, fakeOAuth });
      await skills(c);
      await modelCatalogue({ ...c, fakeOpenAI });
      await agents(c);
    });
    fakeOAuth.close();
    fakeOpenAI.close();
  }
}

// ---- Areas added by a flag ----
if (flags.github) await github(ctx);
if (flags.ghEvents) {
  // One app and one scripted GitHub for every PR area: each edits the state the fake gh answers from, then polls.
  const gh = createGitHubWorld(join(outDir, 'fake-gh-state.json'));
  await withApp('gh events', await launch(profile, { wipe: true, env: gh.env }), async (h) => {
    const c = { ...ctx, ...h, gh };
    await githubSettingsAndPrList(c);
    await prEvents(c);
    const mockAcct = await commentReviews(c);
    const review = await draftAndPostReview({ ...c, mockAcct });
    await reviewFollowUp(c);
    await largeDiffReview({ ...c, mockAcct });
    await prReviewDiscussion({ ...c, review });
    await failedReview({ ...c, mockAcct });
    await conflicts(c);
    await mergeAndClose(c);
    await inboxTiers(c);
    await reviewersChip(c);
    await failedRefresh(c);
    await mergedPr(c);
  });
}
if (flags.pipeline) await pipelines(ctx);
if (flags.oncall) {
  // One app and one set of fake services for every on-call area; the first alert is worked on throughout.
  const world = await startOncallWorld(outDir);
  await withApp('on-call', await launch(join(outDir, 'profile-oncall'), { wipe: true, env: world.env }), async (h) => {
    const c = { ...ctx, ...h, ...world };
    const a1 = await firstAlerts(c);
    await alertDrawer({ ...c, a1 });
    await investigationDiscussion({ ...c, a1 });
    await expiredLoginAndSettings(c);
    await reopenedIncident({ ...c, a1 });
    await offCallAndAutoAck(c);
    await burstAndStorm(c);
    await oncallProviders(c);
  });
  if (flags.live) await oncallLive({ ...ctx, ...world });
  world.close();
}
if (flags.issues) await issues(ctx);
if (flags.onboarding) await onboarding(ctx);
if (flags.reset) await reset(ctx);
if (flags.hostile) await hostileContent(ctx);
mock.close();

process.exit(summary(outDir));
