import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { awsFiles, startFakeAws } from '../fakes/fake-aws.mjs';
import { check } from '../lib/check.mjs';
import { reaches, sleep } from '../lib/wait.mjs';

/** The onboarding wizard: skip everything, Run setup again, model / GitHub / logs tests, quit and resume, finish. */
export async function onboarding({ outDir, launch, mock }) {
  const aws = await startFakeAws();
  const home = join(outDir, 'onboarding-home');
  rmSync(home, { recursive: true, force: true });
  const emptyGh = join(outDir, 'gh-empty');
  mkdirSync(emptyGh, { recursive: true });
  const prof = join(outDir, 'profile-onboarding');
  // gh logged out (empty config dir), an isolated ~/.aws with two profiles, AWS pointed at the fake.
  const env = {
    ...awsFiles(home),
    AWS_ENDPOINT_URL_CLOUDWATCH_LOGS: aws.base,
    AWS_ENDPOINT_URL_CLOUDWATCH: aws.base,
    GH_CONFIG_DIR: emptyGh,
    GH_TOKEN: '',
    GITHUB_TOKEN: '',
  };
  const stepOf = (page) => page.getByTestId('onboarding').getAttribute('data-step');
  const click = async (page, name) => {
    await page.locator('.ob-footer').getByRole('button', { name, exact: true }).click();
    await sleep(350);
  };
  // 1) Skip on every step, then Run setup again (its own fresh profile).
  let h = await launch(join(outDir, 'profile-onboarding-skip'), { wipe: true, onboarding: true, env });
  try {
    const { page, invoke, shot } = h;
    await sleep(800);
    check('onboarding: a fresh profile opens the wizard at step 1', (await stepOf(page)) === 'welcome');
    for (let i = 0; i < 9; i++) await click(page, 'Skip for now');
    const atDone = await stepOf(page);
    await shot('onboarding-done-skipped');
    await click(page, 'Open the Inbox');
    const banner = page.getByTestId('setup-banner');
    const bannerText = (await banner.textContent().catch(() => '')) ?? '';
    check(
      'onboarding: Skip on every step reaches Done; finishing with nothing set up leaves the setup banner in the Inbox',
      atDone === 'done' && (await page.locator('nav.nav').count()) === 1 && /Setup is \d+ of 10 steps done/.test(bannerText),
      `${atDone}; "${bannerText}"`,
    );
    const before = {
      accounts: (await invoke('accounts:list')).length,
      levels: JSON.stringify(await invoke('autonomy:list')),
      general: JSON.stringify(await invoke('settings:getGeneral')),
    };
    await h.nav('Settings');
    await h.tab('General');
    await page.getByTestId('run-setup-again').getByRole('button', { name: 'Run setup again' }).click();
    await sleep(500);
    const ob = await invoke('onboarding:get');
    const after = {
      accounts: (await invoke('accounts:list')).length,
      levels: JSON.stringify(await invoke('autonomy:list')),
      general: JSON.stringify(await invoke('settings:getGeneral')),
    };
    check(
      'onboarding: Run setup again reopens at step 1 with nothing lost',
      (await stepOf(page)) === 'welcome' && JSON.stringify(before) === JSON.stringify(after) && ob.state.done.github === 'skipped' && !!ob.state.finishedAt,
      `step ${await stepOf(page)}`,
    );
  } catch (e) {
    check('onboarding (skip everything) completed', false, e.stack ?? String(e));
  } finally {
    await h.app.close();
  }
  // 2) A first run that sets things up, skips two steps, quits at step 5 and resumes there.
  h = await launch(prof, { wipe: true, onboarding: true, env });
  try {
    const { page, invoke, shot } = h;
    await sleep(800);
    await click(page, 'Continue'); // welcome
    await page.getByRole('button', { name: 'Start with everything in Observe (recommended)' }).click();
    await sleep(400);
    // The model step: a keyless OpenAI-compatible provider (the mock) with a priced model; Test shows model and cost.
    await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: mock.base });
    const mockAcct = await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'MockAI (keyless)' });
    // The mock always answers as mock-large, so that's the one priced (the test picks the cheapest priced model).
    await invoke('models:refresh', { accountId: mockAcct.id });
    await invoke('models:update', { provider: 'mockai', id: 'mock-large', patch: { inPrice: 1, outPrice: 2, enabled: true } });
    await sleep(400);
    const modelCard = page.getByTestId('ob-model-test');
    await modelCard.getByRole('button', { name: 'Test' }).click();
    const result = modelCard.getByTestId('ob-test-result');
    await result.waitFor({ timeout: 20_000 });
    const modelText = (await result.textContent()) ?? '';
    await shot('onboarding-model-test');
    check(
      'onboarding: the model Test runs one turn on a fake provider and shows model, account and cost',
      (await stepOf(page)) === 'model' && modelText.includes('mock-large') && modelText.includes('MockAI (keyless)') && modelText.includes('$0.0014'),
      modelText,
    );
    await click(page, 'Continue'); // model
    await click(page, 'Skip for now'); // failover (skip 1)
    // GitHub with gh logged out: plain instructions, not an error wall.
    await page.getByRole('button', { name: 'Test', exact: true }).click();
    const ghResult = page.getByTestId('ob-test-result');
    await ghResult.waitFor({ timeout: 30_000 });
    const ghText = (await ghResult.textContent()) ?? '';
    await shot('onboarding-github-logged-out');
    check(
      'onboarding: GitHub Test with gh logged out shows what to run, not an error wall',
      (await stepOf(page)) === 'github' && /gh auth login|brew install gh/.test(ghText) && !/Command failed|graphql/i.test(ghText) && ghText.length < 400,
      ghText,
    );
  } catch (e) {
    check('onboarding (first launch) completed', false, e.stack ?? String(e));
  } finally {
    await h.app.close();
  }
  // Quit at step 5 (GitHub) → relaunch resumes at step 5.
  h = await launch(prof, { onboarding: true, env });
  try {
    const { page, invoke, shot } = h;
    await sleep(900);
    check('onboarding: quitting at step 5 and relaunching resumes at step 5', (await stepOf(page)) === 'github', String(await stepOf(page)));
    await click(page, 'Skip for now'); // github (skip 2)
    await click(page, 'Continue'); // on-call
    // Logs: tick the fake-static profile (region read from ~/.aws/config) and Test against fake AWS.
    await page.getByRole('checkbox', { name: 'Use AWS profile fake-static' }).check();
    await sleep(500);
    const s = await invoke('oncall:getSettings');
    await page.locator('.ob-body').getByRole('button', { name: 'Test', exact: true }).click();
    const testResult = async () =>
      (await page
        .getByTestId('ob-test-result')
        .textContent()
        .catch(() => '')) ?? '';
    await reaches(async () => /fake-static/.test(await testResult()), 15_000);
    const logsText = await testResult();
    await shot('onboarding-logs');
    check(
      'onboarding: Logs lists ~/.aws profiles with their region; a ticked one is saved and Test checks it against fake AWS',
      s.aws.length === 1 && s.aws[0].profile === 'fake-static' && s.aws[0].region === 'us-east-1' && /fake-static: ok/.test(logsText),
      `${JSON.stringify(s.aws)} · ${logsText}`,
    );
    await click(page, 'Continue'); // logs
    await click(page, 'Continue'); // autonomy (nothing raised without a confirm)
    await click(page, 'Continue'); // notify
    await click(page, 'Open the Inbox');
    const levelsAfter = await invoke('autonomy:list');
    const ob = await invoke('onboarding:get');
    const steps = JSON.parse((await h.app.evaluate(() => globalThis.__harnessTest.lastEventMeta('onboarding_finished'))) ?? '{}');
    check(
      'onboarding: finishing after skipping two steps hides the banner; autonomy stays at Observe',
      !!ob.state.finishedAt && !ob.banner.show && (await page.getByTestId('setup-banner').count()) === 0 && levelsAfter.every((t) => t.autonomy === 'observe'),
      `${JSON.stringify(ob.banner)} skipped=${JSON.stringify(steps.skipped ?? null)}`,
    );
    const m = await invoke('onboarding:metrics');
    await h.nav('Metrics');
    await sleep(500);
    const tile =
      (await page
        .getByTestId('onboarding-tile')
        .textContent()
        .catch(() => '')) ?? '';
    check(
      'onboarding: onboarding_step / onboarding_finished are tracked and Metrics shows the Onboarding tile',
      m.finished >= 1 &&
        m.steps.some((x) => x.step === 'model' && x.testOk >= 1) &&
        m.steps.some((x) => x.step === 'github' && x.testFailed >= 1) &&
        tile.includes('Onboarding'),
      tile.slice(0, 200),
    );
    await shot('onboarding-metrics');
  } catch (e) {
    check('onboarding (resume) completed', false, e.stack ?? String(e));
  } finally {
    await h.app.close();
    aws.close();
  }
}
