import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '../lib/check.mjs';
import { gitc } from '../lib/git.mjs';
import { pick } from '../lib/ui.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * Merge-state badges and the Actions menu on PRs that are approved but not mergeable, and
 * conflict resolution against a real local git origin. With --live a real Claude agent resolves
 * the conflict, is stopped once from Processes, and its result is pushed to the local origin.
 * Adds PRs #2 (conflicting) and #3 (blocked) to the world; mergeAndClose uses them next.
 */
export async function conflicts({ outDir, flags, page, invoke, shot, nav, livePids, gh, harnessTest }) {
  const { world, save, prNode } = gh;
  const gitRoot = join(outDir, 'git-world');
  rmSync(gitRoot, { recursive: true, force: true });
  // Named as the repository is, so the checkout counts as a clone of acme/web when it is chosen below.
  const origin = join(gitRoot, 'acme', 'web.git');
  const seed = join(gitRoot, 'seed');
  const checkout = join(gitRoot, 'checkout');
  mkdirSync(origin, { recursive: true });
  mkdirSync(join(seed, 'src'), { recursive: true });
  const cfg = (timeout, retries) =>
    `export const config = {\n  service: 'payments',\n  timeoutMs: ${timeout},\n  retries: ${retries},\n};\n\nexport function describe(): string {\n  return \`\${config.service} (\${config.timeoutMs}ms)\`;\n}\n`;
  gitc(origin, 'init', '--bare', '-q');
  gitc(seed, 'init', '-q');
  writeFileSync(join(seed, 'src/config.ts'), cfg(1000, 1));
  gitc(seed, 'add', '.');
  gitc(seed, 'commit', '-qm', 'config');
  gitc(seed, 'checkout', '-qb', 'conflict-feat');
  // The PR raises the timeout; main meanwhile raised retries on the adjacent line → conflict.
  writeFileSync(join(seed, 'src/config.ts'), cfg(5000, 1).replace("service: 'payments',", "service: 'payments', // PR: slower upstream"));
  gitc(seed, 'commit', '-qam', 'Raise timeout');
  gitc(seed, 'checkout', '-q', 'main');
  writeFileSync(join(seed, 'src/config.ts'), cfg(1000, 3).replace("service: 'payments',", "service: 'payments-v2',"));
  gitc(seed, 'commit', '-qam', 'Rename service, more retries');
  gitc(seed, 'remote', 'add', 'origin', origin);
  gitc(seed, 'push', '-q', 'origin', 'main', 'conflict-feat');
  gitc(gitRoot, 'clone', '-q', origin, checkout);
  const featHead = gitc(origin, 'rev-parse', 'conflict-feat').trim();
  const repoInfo = { nameWithOwner: 'acme/web', viewerDefaultMergeMethod: 'SQUASH' };
  world.prs.push(
    prNode(2, 'me', { headRefName: 'conflict-feat', reviewDecision: 'APPROVED', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', repository: repoInfo }),
  );
  world.prs.push(prNode(3, 'me', { mergeStateStatus: 'BLOCKED', repository: repoInfo }));
  Object.assign(
    world.prs.find((p) => p.id === 'N10'),
    { reviewDecision: 'APPROVED', mergeStateStatus: 'BEHIND' },
  );
  save();
  await invoke('prs:refresh');
  // The checkout is chosen as in Settings › Repos: through the folder dialog, which a test run answers.
  const webRepo = (await invoke('repos:list')).find((r) => r.slug === 'acme/web') ?? (await invoke('repos:add', { slug: 'acme/web' }));
  await harnessTest('pickNext', [checkout]);
  await invoke('repos:pickCheckout', { id: webRepo.id });
  await nav('Inbox');
  await nav('PRs');
  await page.getByLabel('Active within').selectOption('any');
  await sleep(500);
  const row2 = page.locator('tr[data-pr="acme/web#2"]');
  const row3 = page.locator('tr[data-pr="acme/web#3"]');
  const row10 = page.locator('tr[data-pr="acme/web#10"]');
  const chips = async (row) => (await row.locator('.chip').allTextContents()).join(',');
  check(
    'approved-but-not-mergeable is visible: conflicts / blocked / behind badges, Merge only when mergeable',
    (await row2.getByRole('button', { name: 'conflicts', exact: true }).count()) === 1 &&
      (await chips(row2)).includes('approved') &&
      (await chips(row3)).includes('blocked') &&
      (await chips(row10)).includes('approved') &&
      (await chips(row10)).includes('behind base') &&
      (await page.locator('th', { hasText: 'Actions' }).count()) >= 1,
    `#2 ${await chips(row2)} | #3 ${await chips(row3)} | #10 ${await chips(row10)}`,
  );
  await row2.getByRole('button', { name: /^Actions/ }).click();
  const mergeItem = page.getByRole('menuitem', { name: /^Merge/ });
  const menuText = (await page.getByRole('menu').textContent()) ?? '';
  check(
    'Actions menu lists every action; unavailable ones are disabled with the reason (Merge on a conflicting PR)',
    (await mergeItem.isDisabled()) &&
      menuText.includes('not mergeable: Merge conflicts') &&
      menuText.includes('Close PR') &&
      menuText.includes('Resolve conflicts') &&
      menuText.includes('Open on GitHub'),
    menuText,
  );
  await shot('prs-actions-menu');
  await page.keyboard.press('Escape');
  await shot('prs-merge-badges');
  let noClaude = '';
  try {
    await invoke('prs:resolveConflicts', { prId: 'acme/web#2', accountId: null, modelId: null });
  } catch (e) {
    noClaude = String(e.message ?? e);
  }
  check('conflict resolution needs a Claude subscription account', /Claude subscription account/.test(noClaude), noClaude);

  if (flags.live) {
    await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Claude (default login)', configDir: null });
    const latest = async () => (await invoke('prs:list')).find((p) => p.id === 'acme/web#2').latestConflictResolution;
    // 1) Start from the badge, then stop it from the Processes tab while the agent runs.
    page.once('dialog', (d) => void d.accept());
    await row2.getByRole('button', { name: 'conflicts', exact: true }).click();
    let jobs = [];
    for (let i = 0; i < 120; i++) {
      jobs = await invoke('jobs:list');
      if (jobs[0]?.progress?.startsWith('Agent resolving')) break;
      await sleep(250);
    }
    await sleep(4000); // let the claude process get going
    await nav('PRs');
    await page.getByLabel('Active within').selectOption('any');
    await sleep(500);
    const buttonsRow = row2.locator('.act-buttons');
    check(
      'while running, Stop sits next to the Actions menu (not on the status line)',
      (await buttonsRow.getByRole('button', { name: /^Actions/ }).count()) === 1 &&
        (await buttonsRow.getByRole('button', { name: 'Stop' }).count()) === 1 &&
        (await row2.locator('.act-status').getByRole('button', { name: 'Stop' }).count()) === 0,
    );
    await shot('prs-running-stop');
    await nav('Processes');
    await sleep(400);
    const ongoingRows = await page.locator('[data-section="Running"] .proc-item').count();
    const navBadge = await page
      .locator('nav.nav button', { hasText: /^Processes/ })
      .locator('.badge')
      .textContent()
      .catch(() => '');
    await page.locator('[data-section="Running"] .proc-item').first().getByRole('button', { name: 'Show log' }).click();
    await sleep(3000);
    const liveLog =
      (await page
        .locator('[data-section="Running"] .proc-log')
        .textContent()
        .catch(() => '')) ?? '';
    await shot('processes-running');
    await page.locator('[data-section="Running"]').getByRole('button', { name: 'Stop' }).click();
    let stopped;
    for (let i = 0; i < 80; i++) {
      stopped = await latest();
      if (stopped?.status !== 'running') break;
      await sleep(250);
    }
    const stoppedRun = (await invoke('prs:getConflictResolution', { id: stopped.id })).run;
    await sleep(500);
    check(
      'Processes lists the running resolution (nav badge) with a live agent log, and Stop ends it, killing the agent and removing the worktree',
      ongoingRows === 1 &&
        navBadge === '1' &&
        liveLog.includes('Conflicted files: src/config.ts') &&
        liveLog.includes('Agent resolving') &&
        jobs[0]?.kind === 'conflict_resolution' &&
        stopped.status === 'error' &&
        stopped.errorText === 'Stopped by you' &&
        stoppedRun.worktreePath === null &&
        (await invoke('jobs:list')).length === 0 &&
        (await livePids()).length === 0,
      `rows=${ongoingRows} badge=${navBadge} log=${liveLog.length} ${stopped?.status} ${stopped?.errorText} wt=${stoppedRun.worktreePath} pids=${(await livePids()).length}`,
    );
    await shot('ongoing-stopped');

    // 2) Run it to completion with the real agent, review the report, push to the LOCAL bare origin.
    await nav('PRs');
    await page.getByLabel('Active within').selectOption('any');
    await sleep(400);
    await pick(page, row2, 'Retry conflict resolution');
    let run;
    const t0 = Date.now();
    for (let i = 0; i < 1200; i++) {
      run = await latest();
      if (run?.status !== 'running') break;
      await sleep(500);
    }
    const loaded = await invoke('prs:getConflictResolution', { id: run.id });
    const resolved = loaded.run.worktreePath ? readFileSync(join(loaded.run.worktreePath, 'src/config.ts'), 'utf8') : '';
    check(
      'real Claude agent resolves the conflict: no markers, both intents kept, local merge commit, report note',
      loaded.run.status === 'ready' &&
        loaded.run.files.join() === 'src/config.ts' &&
        !/^(<{7}|={7}|>{7})/m.test(resolved) &&
        resolved.includes('5000') &&
        resolved.includes('retries: 3') &&
        loaded.note?.body.startsWith('## Summary') &&
        !loaded.note.body.includes('did not write a summary') &&
        loaded.note.body.includes('## Files') &&
        gitc(origin, 'rev-parse', 'conflict-feat').trim() === featHead,
      `${loaded.run.status} ${loaded.run.errorText ?? ''} in ${Math.round((Date.now() - t0) / 1000)}s\n${resolved}\n${loaded.note?.body.slice(0, 600)}`,
    );
    await row2.getByRole('button', { name: /Conflicts resolved · review and push/ }).click();
    await sleep(600);
    await shot('conflict-report');
    await page.getByRole('button', { name: 'Push to conflict-feat' }).click();
    for (let i = 0; i < 60; i++) {
      if ((await invoke('prs:getConflictResolution', { id: run.id })).run.status !== 'ready') break;
      await sleep(250);
    }
    const pushedRun = (await invoke('prs:getConflictResolution', { id: run.id })).run;
    const newHead = gitc(origin, 'rev-parse', 'conflict-feat').trim();
    const parents = gitc(origin, 'rev-list', '--parents', '-n1', newHead).trim().split(' ').slice(1);
    const mainHead = gitc(origin, 'rev-parse', 'main').trim();
    check(
      'Push (confirmed) fast-forwards the PR branch on the local origin with the merge commit; worktree removed',
      pushedRun.status === 'pushed' && parents.includes(featHead) && parents.includes(mainHead) && pushedRun.worktreePath === null,
      `${pushedRun.status} ${pushedRun.errorText ?? ''} parents=${parents.join(',')}`,
    );
    await shot('conflict-pushed');
    await nav('Processes');
    await sleep(400);
    const doneConflict = page.locator('[data-section="Completed"] .proc-item', { hasText: 'Resolve conflicts acme/web#2' }).first();
    await doneConflict.getByRole('button', { name: 'Show log' }).click();
    await sleep(800);
    const agentLog = (await doneConflict.locator('.proc-log').textContent()) ?? '';
    check(
      'completed conflict process keeps the agent log: tool calls, agent messages, marker check',
      /tool(Read|Edit|Grep|Glob)/.test(agentLog) && agentLog.includes('agent') && agentLog.includes('Checked: no conflict markers remain'),
      agentLog.slice(0, 500),
    );
    await shot('processes-agent-log');
  }
}
