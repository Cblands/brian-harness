import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { check } from '../lib/check.mjs';
import { gitc } from '../lib/git.mjs';
import { pick } from '../lib/ui.mjs';
import { reaches, sleep, waitFor as poll } from '../lib/wait.mjs';

/**
 * PR pipelines end to end: fake gh, a local git origin with a buggy PR and a failing test, two
 * mock providers (so diversity has a choice). Settings › Repos, Start on my PR rows only,
 * review → validation with a test run → wait → Continue from the Inbox → Apply pauses without a
 * coding account, the row's timeline, Stop, and quit-and-relaunch resuming the stage. With
 * --live: real Claude Code fixes the bug (tests pass, push proposal, approve, CI, comments
 * proposal, final validation, ready to merge, no merge), and an impossible fix gives up after
 * one cycle.
 */
export async function pipelines({ outDir, flags, launch, mock }) {
  const statePath = join(outDir, 'fake-gh-pipeline.json');
  const prof = join(outDir, 'profile-pipeline');
  const iso = (t) => new Date(t).toISOString();
  const T = Date.now();
  const root = join(outDir, 'pipeline-world');
  rmSync(root, { recursive: true, force: true });
  // Named like the repo, so the checkout's origin passes for a clone of acme/calc when it is chosen in Settings.
  const origin = join(root, 'acme', 'calc.git');
  const seed = join(root, 'seed');
  const checkout = join(root, 'checkout');
  mkdirSync(origin, { recursive: true });
  mkdirSync(seed, { recursive: true });
  gitc(origin, 'init', '--bare', '-q');
  gitc(seed, 'init', '-q');
  writeFileSync(join(seed, 'calc.sh'), 'add() { echo $(( $1 + $2 )); }\n');
  writeFileSync(join(seed, 'test.sh'), '. ./calc.sh\n[ "$(add 2 3)" = 5 ] || { echo "add 2 3 gave $(add 2 3), expected 5"; exit 1; }\necho ok\n');
  gitc(seed, 'add', '.');
  gitc(seed, 'commit', '-qm', 'calc');
  gitc(seed, 'checkout', '-qb', 'pipe-feat');
  writeFileSync(join(seed, 'calc.sh'), 'add() { echo $(( $1 - $2 )); }\n');
  gitc(seed, 'commit', '-qam', 'Faster add');
  // An impossible fix: the base branch's test contradicts itself (outside the PR's diff), the PR breaks add.
  gitc(seed, 'checkout', '-q', 'main');
  gitc(seed, 'checkout', '-qb', 'strict-main');
  writeFileSync(join(seed, 'test.sh'), '. ./calc.sh\n[ "$(add 2 3)" = 5 ] && [ "$(add 2 3)" = 6 ] || { echo "add 2 3 must be 5 and 6"; exit 1; }\n');
  gitc(seed, 'commit', '-qam', 'Stricter tests');
  gitc(seed, 'checkout', '-qb', 'pipe-impossible');
  writeFileSync(join(seed, 'calc.sh'), 'add() { echo $(( $1 - $2 )); }\n');
  gitc(seed, 'commit', '-qam', 'Faster add');
  gitc(seed, 'remote', 'add', 'origin', origin);
  gitc(seed, 'push', '-q', 'origin', 'main', 'pipe-feat', 'strict-main', 'pipe-impossible');
  gitc(root, 'clone', '-q', origin, checkout);
  const sha = (b) => gitc(origin, 'rev-parse', b).trim();
  const url = (n) => `https://github.com/acme/calc/pull/${n}`;
  const repoInfo = { nameWithOwner: 'acme/calc', viewerDefaultMergeMethod: 'SQUASH' };
  const prNode = (n, author, head, title, base = 'main') => ({
    id: `P${n}`,
    number: n,
    title,
    url: url(n),
    isDraft: false,
    createdAt: iso(T - 3_600_000),
    updatedAt: iso(T - 60_000),
    reviewDecision: 'REVIEW_REQUIRED',
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'BLOCKED',
    additions: 1,
    deletions: 1,
    changedFiles: 1,
    headRefName: head,
    baseRefName: base,
    headRefOid: sha(head),
    repository: repoInfo,
    author: { login: author },
    commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] },
  });
  const details = (head, title, base = 'main') => ({
    title,
    body: 'Speeds up add.',
    author: { login: 'me' },
    baseRefName: base,
    headRefName: head,
    headRefOid: sha(head),
    files: [{ path: 'calc.sh', additions: 1, deletions: 1 }],
    commits: [{ messageHeadline: title }],
  });
  const world = {
    login: 'me',
    teams: [],
    members: {},
    requested: [],
    prs: [prNode(1, 'me', 'pipe-feat', 'Faster add'), prNode(2, 'bob', 'pipe-feat', 'Bob’s change')],
    activity: {},
    threads: {},
    checks: {},
    details: { [url(1)]: details('pipe-feat', 'Faster add'), [url(3)]: details('pipe-impossible', 'Faster add, strict', 'strict-main') },
    diffs: { [url(1)]: gitc(seed, 'diff', 'main', 'pipe-feat'), [url(3)]: gitc(seed, 'diff', 'strict-main', 'pipe-impossible') },
  };
  const save = () => writeFileSync(statePath, JSON.stringify(world));
  const reload = () => Object.assign(world, JSON.parse(readFileSync(statePath, 'utf8')));
  save();
  const env = { BRIAN_GH_BIN: resolve('e2e/fakes/fake-gh.mjs'), BRIAN_FAKE_GH_STATE: statePath, BRIAN_CI_POLL_MS: '300' };
  let g = await launch(prof, { wipe: true, env });
  const runsOf = (prId) => g.invoke('pipelineRuns:forPr', { prId });
  // Stages take a while: poll less often than the default, for up to a minute.
  const waitFor = (what, fn, timeoutMs = 60_000) => poll(what, fn, timeoutMs, 400);
  try {
    // Two mock providers so diversity can pick a different one for the validator.
    for (const id of ['mocka', 'mockb']) {
      await g.invoke('providers:create', { id, label: id === 'mocka' ? 'Mock A' : 'Mock B', family: 'openai', baseUrl: mock.base });
      await g.invoke('models:create', {
        provider: id,
        id: 'mock-large',
        displayName: 'Mock Large',
        inPrice: 1,
        outPrice: 1,
        cacheReadPrice: null,
        cacheWritePrice: null,
        contextWindow: null,
      });
      await g.invoke('accounts:create', { provider: id, kind: 'api', label: id === 'mocka' ? 'Mock A' : 'Mock B' });
    }
    await g.invoke('github:setSettings', { teammates: ['bob'] });

    // ---- Settings › Repos: add by name (default branch from gh), point at the clone, set the test command ----
    await g.nav('Settings');
    await g.tab('Repos');
    await g.page.getByLabel('Repository').fill('acme/calc');
    await g.page.getByRole('button', { name: 'Add repo' }).click();
    await waitFor('the repo row', async () => (await g.page.locator('[data-repo="acme/calc"]').count()) === 1);
    let repo = (await g.invoke('repos:list')).find((r) => r.slug === 'acme/calc');
    await g.harnessTest('pickNext', [checkout]);
    await g.page.locator('[data-repo="acme/calc"]').getByRole('button', { name: 'Choose…' }).click();
    await waitFor('the chosen clone', async () => (await g.invoke('repos:list')).find((r) => r.id === repo.id).localPath === checkout);
    await g.tab('Pipelines');
    await g.tab('Repos');
    const card = g.page.locator('[data-repo="acme/calc"]');
    await card.getByLabel('Test command').fill('sh test.sh');
    await card.getByLabel('Test command').press('Enter');
    await reaches(async () => (await g.invoke('repos:list')).find((r) => r.slug === 'acme/calc')?.testCommand === 'sh test.sh', 5000);
    repo = (await g.invoke('repos:list')).find((r) => r.slug === 'acme/calc');
    await g.shot('pipeline-repos');
    check(
      'Settings › Repos: a repo added by name gets its default branch from GitHub; its clone and test command are saved',
      repo.defaultBranch === 'main' && repo.testCommand === 'sh test.sh' && (await card.textContent()).includes(checkout),
      JSON.stringify({ branch: repo.defaultBranch, clone: repo.localPath === checkout, test: repo.testCommand }),
    );
    // Running a repository's commands is a switch of its own (code.run), off until raised; the tab says so.
    const offNotice = await g.page.getByTestId('code-run-off').count();
    await g.invoke('autonomy:set', { kind: 'code.run', level: 'act_with_approval' });
    await reaches(async () => (await g.page.getByTestId('code-run-off').count()) === 0, 5000);
    const stillOff = await g.page.getByTestId('code-run-off').count();
    check(
      'Settings › Repos says commands are off while code.run is at Observe, and stops saying so once it is raised',
      offNotice === 1 && stillOff === 0,
      `notice before ${offNotice}, after ${stillOff}`,
    );

    // ---- Start only on my PRs ----
    await g.invoke('prs:refresh');
    await g.nav('PRs');
    await g.page.getByLabel('Active within').selectOption('any');
    await sleep(500);
    const row1 = g.page.locator('tr[data-pr="acme/calc#1"]');
    const row2 = g.page.locator('tr[data-pr="acme/calc#2"]');
    await row2.getByRole('button', { name: /^Actions/ }).click();
    const teamMenu = (await g.page.getByRole('menu').textContent()) ?? '';
    await g.page.keyboard.press('Escape');
    await row1.getByRole('button', { name: /^Actions/ }).click();
    const myMenu = (await g.page.getByRole('menu').textContent()) ?? '';
    await g.page.keyboard.press('Escape');
    check(
      'Start pipeline is on my PR rows only, never on a team PR',
      myMenu.includes('Start pipeline') && !/pipeline/i.test(teamMenu),
      `team menu: ${teamMenu.slice(0, 100)}`,
    );

    // ---- Start from the row: reviewer (one mock) → validator (the other mock, runs the tests) → waits to start Apply ----
    await pick(g.page, row1, 'Start pipeline');
    const waiting = await waitFor('the run to wait before Apply', async () => {
      const r = (await runsOf('acme/calc#1')).runs[0];
      return r?.status === 'waiting_approval' && r.state.waitingOn === 'stage' ? r : null;
    });
    const passes = (await runsOf('acme/calc#1')).stageRuns[waiting.id].filter((x) => x.stageKind === 'review');
    const validation = passes[1]?.noteId ? await g.invoke('notes:get', { id: passes[1].noteId }) : null;
    check(
      'pipeline: pass 1 reviews; pass 2 validates on another provider after running the tests (bug confirmed, nit dismissed); then it waits to start Apply',
      passes.length === 2 &&
        passes.every((x) => x.status === 'done') &&
        passes[0].providerId !== passes[1].providerId &&
        passes[1].findings.map((f) => `${f.id}:${f.verdict}`).join() === 'F1:confirmed,F2:dismissed' &&
        /gave -1, expected 5/.test(validation?.body ?? '') &&
        waiting.currentStage === 1 &&
        waiting.state.pending.map((f) => f.id).join() === 'F1' &&
        /Approve to start Apply fixes/.test(waiting.waitReason ?? ''),
      `${passes.map((x) => `${x.providerId}:${x.status}:${(x.findings ?? []).map((f) => `${f.id}=${f.verdict}`).join('/')}`).join(' | ')} · ${waiting.waitReason}`,
    );
    await g.nav('Inbox');
    await sleep(400);
    const waitRow = g.page.locator('.inbox-item[data-kind="pipeline_waiting"]');
    const hasContinue = await waitRow.getByRole('button', { name: 'Continue' }).count();
    await g.shot('pipeline-inbox-waiting');
    await waitRow.getByRole('button', { name: 'Continue' }).click();
    const paused = await waitFor('Apply to pause without a coding account', async () => {
      const r = (await runsOf('acme/calc#1')).runs[0];
      return r?.status === 'paused' ? r : null;
    });
    await sleep(400);
    const pausedRow = await g.page.locator('.inbox-item[data-kind="pipeline_paused"]').getByRole('button', { name: 'Resume' }).count();
    check(
      'Continue in the Inbox starts the next stage; Apply pauses with a clear reason when no Claude Code / Codex account exists (Inbox row with Resume)',
      hasContinue === 1 && pausedRow === 1 && /Apply needs a Claude Code or Codex subscription account/.test(paused.waitReason ?? ''),
      paused.waitReason,
    );
    await g.nav('PRs');
    await sleep(500);
    const chipBtn = row1.locator('button.chip-button', { hasText: 'pipeline' });
    const chip = (await chipBtn.textContent()) ?? '';
    await chipBtn.click();
    await sleep(500);
    const drawer = g.page.getByTestId('pipeline-drawer');
    const timeline = (await drawer.textContent()) ?? '';
    await g.shot('pipeline-drawer');
    check(
      "the PR row shows the run's stage and opens its timeline (stage runs, providers, costs, reports)",
      chip.includes('Apply fixes 2/6') &&
        (await drawer.locator('[data-stage-run]').count()) >= 2 &&
        timeline.includes('report') &&
        timeline.includes('mocka') &&
        timeline.includes('mockb'),
      `${chip} · ${timeline.slice(0, 160)}`,
    );
    g.page.once('dialog', (d) => void d.accept());
    await drawer.getByRole('button', { name: 'Stop' }).first().click();
    const stopped = await reaches(async () => (await runsOf('acme/calc#1')).runs[0]?.status === 'stopped');
    await drawer.getByRole('button', { name: 'Close' }).click();
    check('Stop from the timeline ends the run', stopped, (await runsOf('acme/calc#1')).runs[0]?.status);
    await g.nav('Metrics');
    await sleep(500);
    const precisionTile = ((await g.page.locator('.tile[data-key="review_precision"] .tile-value').textContent()) ?? '').trim();
    const pipelineRows = await g.page.locator('tr', { hasText: 'finding_confirmed' }).count();
    await g.shot('pipeline-metrics');
    check(
      'Metrics: a "Review precision" tile (validator confirmed / judged) and the pipeline event kinds',
      precisionTile === '50%' && pipelineRows >= 1,
      `tile ${precisionTile}, rows ${pipelineRows}`,
    );

    // ---- Quit mid-stage and relaunch: the run resumes from the same stage ----
    reload();
    world.details[url(1)].title = 'Faster add SLOW-AGENT'; // the mock model hangs on this reviewer turn
    save();
    const run2 = await g.invoke('pipelineRuns:start', { prId: 'acme/calc#1' });
    await waitFor('the reviewer to be running', async () => (await g.invoke('jobs:list')).some((j) => j.kind === 'pipeline_stage' && j.status === 'running'));
    await g.app.close();
    g = await launch(prof, { env });
    const resumed = await waitFor(
      'the run to re-enter its stage',
      async () => {
        const { runs, stageRuns } = await runsOf('acme/calc#1');
        const r = runs.find((x) => x.id === run2.id);
        const reviews = (stageRuns[run2.id] ?? []).filter((x) => x.stageKind === 'review');
        return r && reviews.length >= 2 ? { r, reviews } : null;
      },
      30_000,
    );
    check(
      'quit mid-stage and relaunch: the run resumes from the same stage',
      resumed.r.status === 'running' && resumed.r.currentStage === 0 && resumed.reviews[0].status === 'stopped' && resumed.reviews[1].status === 'running',
      `${resumed.r.status}, stage ${resumed.r.currentStage}: ${resumed.reviews.map((x) => x.status).join(', ')}`,
    );
    await g.invoke('pipelineRuns:stop', { runId: run2.id });
    reload();
    world.details[url(1)].title = 'Faster add';
    save();

    if (flags.live) await pipelineLive({ g, world, save, reload, url, sha, iso, T, prNode, runsOf, waitFor, gitc, origin });
  } catch (e) {
    check('pipeline completed', false, e.stack ?? String(e));
  } finally {
    await g.app.close();
  }
}

/** --live: real Claude Code reviews, validates and fixes; the push, CI, comments, final check and gate; then an impossible fix. */
async function pipelineLive({ g, world, save, reload, url, sha, iso, T, prNode, runsOf, waitFor, gitc, origin }) {
  const { invoke, page } = g;
  const claude = await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Claude (default login)', configDir: null });
  const mockB = (await invoke('accounts:list')).find((a) => a.provider === 'mockb');
  await invoke('autonomy:set', { kind: 'github.push', level: 'act_with_approval' });
  await invoke('autonomy:set', { kind: 'github.comment_actions', level: 'act_with_approval' });
  await invoke('autonomy:set', { kind: 'code.run', level: 'act_with_approval' });
  const onClaude = { providerId: 'anthropic', accountId: claude.id, modelId: 'claude-sonnet-5' };
  const base = (await invoke('pipelines:list')).find((p) => p.isDefault).stages;
  // Claude everywhere except comments (the mock answers comment reviews deterministically); no pauses, so the run flows.
  const stages = base.map((s) => ({
    ...s,
    pause: false,
    ...(s.kind === 'comments' ? { providerId: 'mockb', accountId: mockB.id, modelId: 'mock-large' } : s.kind === 'gate' ? {} : onClaude),
  }));
  const livePipe = await invoke('pipelines:create', { name: 'Live', stages, maxFixCycles: 2, autoStart: false, diversity: false, budgetUsd: null });
  reload();
  world.threads.P1 = [
    {
      id: 'PRRT_p1',
      isResolved: false,
      isOutdated: false,
      path: 'calc.sh',
      line: 1,
      originalLine: 1,
      comments: { nodes: [{ author: { login: 'bob' }, body: 'Could you guard against missing arguments?', createdAt: iso(T), url: 'c1', diffHunk: null }] },
    },
  ];
  save();
  const before = sha('pipe-feat');
  const run = await invoke('pipelineRuns:start', { prId: 'acme/calc#1', pipelineId: livePipe.id });
  const atPush = await waitFor(
    'the push proposal',
    async () => {
      const r = (await runsOf('acme/calc#1')).runs.find((x) => x.id === run.id);
      if (r?.status === 'paused' || r?.status === 'stopped') return r;
      return r?.state.waitingOn === 'proposal' ? r : null;
    },
    30 * 60_000,
  );
  const sr = (await runsOf('acme/calc#1')).stageRuns[run.id];
  const review = sr.filter((x) => x.stageKind === 'review' && x.stageIndex === 0);
  const apply = sr.find((x) => x.stageKind === 'apply' && x.status === 'waiting');
  const report = apply?.noteId ? await invoke('notes:get', { id: apply.noteId }) : null;
  check(
    'live: Claude reviews (finds the bug), validates it with the tests, and the fix agent commits only after the tests pass; a push proposal waits',
    atPush.state.waitingOn === 'proposal' &&
      review.length >= 2 &&
      review[1].findings.some((f) => f.verdict === 'confirmed' && /calc\.sh/.test(f.path ?? '')) &&
      /Tests \(`sh test.sh`\): passed/.test(report?.body ?? '') &&
      sha('pipe-feat') === before,
    `${atPush.status} ${atPush.waitReason ?? ''} · review: ${review.map((x) => (x.findings ?? []).map((f) => `${f.id}=${f.verdict}`).join('/')).join(' | ')} · ${apply?.summary ?? 'no apply'}`,
  );
  // Approve the push in the Inbox; then CI passes on the pushed commit.
  await g.nav('Inbox');
  await sleep(500);
  await page.locator('.inbox-item[data-kind="proposal"]', { hasText: 'Push pipeline fixes' }).getByRole('button', { name: 'Approve' }).click();
  const pushed = await waitFor('the push', async () => (sha('pipe-feat') !== before ? sha('pipe-feat') : null), 60_000);
  reload();
  world.checks[url(1)] = {
    headRefOid: pushed,
    statusCheckRollup: [
      { __typename: 'CheckRun', name: 'test', status: 'COMPLETED', conclusion: 'SUCCESS', detailsUrl: 'https://github.com/acme/calc/actions/runs/1/job/1' },
    ],
  };
  save();
  const gate = await waitFor(
    'the gate',
    async () => {
      const r = (await runsOf('acme/calc#1')).runs.find((x) => x.id === run.id);
      if (r?.status === 'paused' || r?.status === 'stopped' || r?.status === 'done') return r;
      return r?.state.waitingOn === 'gate' ? r : null;
    },
    30 * 60_000,
  );
  const all = (await runsOf('acme/calc#1')).stageRuns[run.id];
  const finalCheck = all.filter((x) => x.stageKind === 'review' && x.stageIndex === 4);
  const commentProposal = (await invoke('proposals:list', { status: 'proposed' })).find(
    (p) => p.taskKind === 'github.comment_actions' && p.sourceKind === 'pipeline',
  );
  await g.nav('Inbox');
  await sleep(500);
  const ready = await page.locator('.inbox-item[data-kind="pipeline_ready_to_merge"]').count();
  reload();
  check(
    'live: approved push lands (plain push), CI passes, a review comment gets a reply proposal, the final check confirms nothing new, "Ready to merge" waits; nothing merged',
    gate.state?.waitingOn === 'gate' &&
      gitc(origin, 'show', `${pushed}:calc.sh`).includes('$1 + $2') &&
      gitc(origin, 'merge-base', '--is-ancestor', before, pushed) === '' &&
      !!commentProposal &&
      finalCheck.at(-1)?.findings?.every((f) => f.verdict !== 'confirmed') &&
      ready === 1 &&
      !(world.mutations ?? []).some((m) => m.kind === 'merge'),
    `${gate.status} ${gate.waitReason ?? ''} · final: ${finalCheck.map((x) => (x.findings ?? []).map((f) => `${f.id}=${f.verdict}`).join('/')).join(' | ')} · comment proposal: ${!!commentProposal} · ready row: ${ready}`,
  );
  await g.shot('pipeline-ready-to-merge');
  await invoke('pipelineRuns:stop', { runId: run.id });

  // ---- An impossible fix gives up after one cycle ----
  reload();
  world.prs.push(prNode(3, 'me', 'pipe-impossible', 'Faster add, strict', 'strict-main'));
  save();
  await invoke('prs:refresh');
  const imp = await invoke('pipelines:create', {
    name: 'Live impossible',
    stages: [
      { ...base[0], ...onClaude, pause: false, params: { maxPasses: 1, stopWhenNoNewConfirmed: true } },
      { ...base[1], ...onClaude, pause: false },
    ],
    maxFixCycles: 1,
    autoStart: false,
    diversity: false,
    budgetUsd: null,
  });
  const r3 = await invoke('pipelineRuns:start', { prId: 'acme/calc#3', pipelineId: imp.id });
  const gaveUp = await waitFor(
    'the run to give up',
    async () => {
      const r = (await runsOf('acme/calc#3')).runs.find((x) => x.id === r3.id);
      return r && r.status !== 'running' ? r : null;
    },
    30 * 60_000,
  );
  check(
    'live: max_fix_cycles=1 and an impossible fix: the run pauses with the non-convergence message after one cycle',
    gaveUp.status === 'paused' && /Needs a human: 1 cycle without convergence/.test(gaveUp.waitReason ?? ''),
    `${gaveUp.status}: ${gaveUp.waitReason}`,
  );
}
