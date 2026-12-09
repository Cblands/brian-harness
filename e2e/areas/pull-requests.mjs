import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { check } from '../lib/check.mjs';
import { prInboxItems } from '../lib/ipc.mjs';
import { openPopover, pick } from '../lib/ui.mjs';
import { reaches, sleep } from '../lib/wait.mjs';

/**
 * Settings › GitHub and the PR list: the team picker, the tools card (which shows the fake gh),
 * the first poll, bot PRs, people from the selected teams, starring and the person filter.
 */
export async function githubSettingsAndPrList({ page, invoke, shot, nav, tab }) {
  const prItems = () => prInboxItems(invoke);
  await nav('Settings');
  await tab('GitHub');
  await sleep(800);
  await page.getByRole('checkbox', { name: 'acme/web' }).check();
  await sleep(400);
  await tab('General');
  // The versions are read by running each tool, which takes a moment.
  await reaches(async () => (await page.locator('[data-testid="tools-card"] tr[data-tool]').allTextContents()).join(' ').includes('9.9.9'), 15_000);
  const toolRows = await page.locator('[data-testid="tools-card"] tr[data-tool]').allTextContents();
  const localClaude = (() => {
    try {
      return execFileSync('claude', ['--version'], { encoding: 'utf8' }).match(/\d+\.\d+\.\d+/)?.[0] ?? 'none';
    } catch {
      return 'none';
    }
  })();
  const localGit = execFileSync('git', ['--version'], { encoding: 'utf8' }).match(/\d+\.\d+(\.\d+)?/)?.[0];
  check(
    'Settings › General lists the CLI versions Brian runs (claude, codex, gh, git) with their paths',
    toolRows.length === 4 &&
      toolRows[0].includes(localClaude) &&
      toolRows[2].includes('9.9.9') &&
      toolRows[2].includes('fake-gh.mjs') &&
      toolRows[3].includes(localGit),
    toolRows.map((r) => r.slice(0, 120)).join(' | '),
  );
  await shot('settings-tools');
  await tab('GitHub');
  await sleep(400);
  const settings = await invoke('github:getSettings');
  check('team picker lists my gh teams and saves the choice', settings.teams.join() === 'acme/web', settings.teams.join());
  await shot('settings-github');
  await invoke('prs:refresh');
  check('first poll records a baseline and raises nothing', (await prItems()).length === 0);

  const botHidden = !(await invoke('prs:list')).some((p) => p.id === 'acme/web#30');
  await invoke('github:setSettings', { includeBots: true });
  await invoke('prs:refresh');
  const botShown = (await invoke('prs:list')).find((p) => p.id === 'acme/web#30');
  await invoke('github:setSettings', { includeBots: false });
  await invoke('prs:refresh');
  check(
    'bot PRs hidden by default, shown with a bot flag when enabled',
    botHidden && botShown?.authorIsBot === true && !(await invoke('prs:list')).some((p) => p.id === 'acme/web#30'),
  );

  // Auto teammates: erin is only in acme/web (no review request, not added by hand).
  const listed = await invoke('prs:list');
  check(
    'PRs by members of selected teams are subscribed automatically',
    listed.some((p) => p.id === 'acme/web#20' && p.inTeam),
    listed.map((p) => p.id).join(', '),
  );
  await sleep(600);
  const people = await page.locator('table.people tbody tr').allTextContents();
  check('Settings lists team members as people', people.some((t) => t.includes('erin')) && !people.some((t) => /^.?me\b/.test(t)), people.join(' | '));
  await nav('PRs');
  await page.getByLabel('Active within').selectOption('any');
  await sleep(400);
  await page.getByRole('button', { name: 'Star erin' }).first().click();
  await sleep(900);
  const starredSection = page.locator('h2', { hasText: 'Starred' });
  const starredTable = starredSection.locator('xpath=following-sibling::*[1]');
  const inStarred = await starredTable.locator('tr[data-pr="acme/web#20"]').count();
  const headings = await page.locator('h2').allTextContents();
  const at = (re) => headings.findIndex((h) => re.test(h));
  check(
    'starring a teammate moves their PRs to Starred, above Team',
    inStarred === 1 && at(/Starred/) >= 0 && at(/Starred/) < at(/^Team/) && (await invoke('github:getSettings')).starred.includes('erin'),
    `inStarred=${inStarred} ${headings.join(' | ')}`,
  );
  await shot('prs-starred');
  {
    // The person filter: starred first, and only that person's PRs in every section.
    const options = await page.getByLabel('Author').locator('option').allTextContents();
    await page.getByLabel('Author').selectOption('erin');
    await sleep(400);
    const rows = await page.locator('tr[data-pr]').evaluateAll((trs) => trs.map((t) => t.getAttribute('data-pr')));
    const erinPrs = (await invoke('prs:list')).filter((p) => p.authorLogin === 'erin').map((p) => p.id);
    check(
      'PRs › person filter: starred people first, only their PRs shown',
      options[0] === 'All people' && options[1] === '★ erin' && rows.length > 0 && rows.every((id) => erinPrs.includes(id)),
      `${options.join(', ')} → ${rows.join(', ')}`,
    );
    await page.getByLabel('Author').selectOption('');
    await sleep(300);
  }
}

/** Merge and Close from the Actions menu, each following its autonomy level; a close proposal approved from the Inbox. */
export async function mergeAndClose({ app, page, invoke, shot, nav, gh, harnessTest }) {
  const { world, save, statePath } = gh;
  const row2 = page.locator('tr[data-pr="acme/web#2"]');
  const row3 = page.locator('tr[data-pr="acme/web#3"]');
  // Merge (now mergeable) and Close, against the fake gh.
  Object.assign(
    world.prs.find((p) => p.id === 'N2'),
    { mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN' },
  );
  save();
  await invoke('prs:refresh');
  await nav('Inbox');
  await nav('PRs');
  await page.getByLabel('Active within').selectOption('any');
  await sleep(500);
  await shot('prs-mergeable');
  // Merge at Act with approval: Brian asks in a dialog of its own (recorded and answered by the test
  // hooks here), and that answer is the approval. Close at Propose: a proposal, approved from the Inbox.
  await invoke('autonomy:set', { kind: 'github.merge', level: 'act_with_approval' });
  await invoke('autonomy:set', { kind: 'github.close', level: 'propose' });
  const raises = (await harnessTest('confirmations')).map((c) => c.message);
  const askedFrom = raises.length;
  const asked = async () => (await harnessTest('confirmations')).slice(askedFrom);
  // The page shows no dialog of its own any more; one would be dismissed and counted here.
  const pageDialogs = [];
  const onDialog = (d) => {
    pageDialogs.push(d.message());
    void d.dismiss();
  };
  page.on('dialog', onDialog);
  await harnessTest('answerConfirmations', false);
  await pick(page, row2, 'Merge');
  await sleep(1000);
  const declined = await asked();
  check(
    'raising a level and merging are asked about by the main process; a no merges nothing and the page shows no error',
    raises.filter((m) => /^Raise “.+” to Act with approval\?$/.test(m)).length >= 1 &&
      declined.length === 1 &&
      declined[0].message === 'Merge acme/web#2' &&
      (await row2.count()) === 1 &&
      (await page.locator('.toast.error').count()) === 0 &&
      !JSON.parse(readFileSync(statePath, 'utf8')).mutations.some((m) => m.kind === 'merge') &&
      !(await invoke('proposals:list', {})).some((x) => x.taskKind === 'github.merge'),
    `${JSON.stringify(raises)} | ${JSON.stringify(declined.map((c) => c.message))}`,
  );
  await harnessTest('answerConfirmations', true);
  // Slow GitHub searches: a poll now takes seconds. The merged row must go at once anyway.
  world.searchDelayMs = 4000;
  save();
  const slowPoll = invoke('prs:refresh');
  await pick(page, row2, 'Merge');
  let goneAfter = null;
  for (let i = 0; i < 60; i++) {
    const confirmedAt = (await asked())[1]?.at;
    if (confirmedAt && (await row2.count()) === 0) {
      goneAfter = Date.now() - confirmedAt;
      break;
    }
    await sleep(100);
  }
  await slowPoll;
  const stillGone = (await row2.count()) === 0 && !(await invoke('prs:list')).some((p) => p.id === 'acme/web#2');
  check(
    'a merged PR leaves the table right after GitHub confirms, not at the next poll, and a poll already running does not bring it back',
    goneAfter !== null && goneAfter < 2500 && stillGone,
    `gone after ${goneAfter} ms; after the slow poll: ${stillGone ? 'still gone' : 'back!'}`,
  );
  {
    // The fake gh changed the state file (the merge); update it in place, not from `world`.
    const cur = JSON.parse(readFileSync(statePath, 'utf8'));
    cur.searchDelayMs = 0;
    writeFileSync(statePath, JSON.stringify(cur));
    Object.assign(world, cur);
  }
  await pick(page, row3, 'Propose: close PR');
  await sleep(800);
  const closeProposal = (await invoke('proposals:list', { status: 'proposed' })).find((x) => x.taskKind === 'github.close');
  const stillOpen = (await invoke('prs:list')).some((p) => p.id === 'acme/web#3');
  {
    // The tray popover shows the proposal with Approve / Reject too.
    await openPopover(app);
    await sleep(800);
    const pop = app.windows().find((w) => w.url().includes('#popover'));
    const row = pop?.locator('.inbox-item[data-kind="proposal"]', { hasText: 'Close acme/web#3' });
    check(
      'the tray popover lists the proposal with Approve and Reject',
      !!row && (await row.getByRole('button', { name: 'Approve' }).count()) === 1 && (await row.getByRole('button', { name: 'Reject' }).count()) === 1,
    );
    await pop?.close();
  }
  await nav('Inbox');
  await sleep(400);
  const proposalRow = page.locator('.inbox-item[data-kind="proposal"]', { hasText: 'Close acme/web#3' });
  const rowShown = (await proposalRow.count()) === 1;
  await shot('inbox-proposal');
  await proposalRow.getByRole('button', { name: 'Approve' }).click();
  await sleep(1500);
  page.off('dialog', onDialog);
  const dialogs = (await asked()).slice(1);
  const closedP = await invoke('proposals:list', {}).then((l) => l.find((x) => x.id === closeProposal?.id));
  check(
    'Merge (Act with approval) is asked about once; Close (Propose) makes an Inbox proposal and runs only when approved, after raising the level',
    dialogs.length === 2 &&
      pageDialogs.length === 0 &&
      dialogs[0].message === 'Merge acme/web#2' &&
      dialogs[1].action === 'Raise and approve' &&
      dialogs[1].detail.includes('github.close is set to Propose') &&
      !!closeProposal &&
      stillOpen &&
      rowShown &&
      closedP?.status === 'executed' &&
      (await invoke('autonomy:list')).find((t) => t.kind === 'github.close').autonomy === 'act_with_approval',
    `${JSON.stringify(dialogs.map((c) => [c.message, c.action]))} page=${JSON.stringify(pageDialogs)} proposal=${closeProposal?.status}→${closedP?.status} stillOpenBeforeApprove=${stillOpen} row=${rowShown}`,
  );
  await nav('PRs');
  const writes = JSON.parse(readFileSync(statePath, 'utf8')).mutations.filter((m) => m.kind === 'merge' || m.kind === 'close');
  const openIds = (await invoke('prs:list')).map((p) => p.id);
  check(
    'Merge (repo default: squash) and Close go through gh after confirmation, and the PRs leave the list',
    JSON.stringify(writes) ===
      JSON.stringify([
        { kind: 'merge', url: 'https://github.com/acme/web/pull/2', flag: '--squash', head: 'sha1' },
        { kind: 'close', url: 'https://github.com/acme/web/pull/3' },
      ]) &&
      !openIds.includes('acme/web#2') &&
      !openIds.includes('acme/web#3') &&
      (await app.evaluate(() => globalThis.__harnessTest.eventCount('pr_merged_by_me'))) === 1 &&
      (await app.evaluate(() => globalThis.__harnessTest.eventCount('pr_closed_by_me'))) === 1,
    JSON.stringify(writes),
  );
  const w = JSON.parse(readFileSync(statePath, 'utf8'));
  world.mutations = w.mutations;
  world.prs = w.prs;
  world.activity = w.activity;
  world.threads = w.threads;
}

/** The review chip on a PR row shows who approved, who asked for changes and who is still requested. */
export async function reviewersChip({ page, shot, nav, gh }) {
  const { world, save, statePath, iso } = gh;
  Object.assign(world, JSON.parse(readFileSync(statePath, 'utf8')));
  world.reviewers = {
    N10: {
      decision: 'APPROVED',
      reviews: [
        {
          state: 'APPROVED',
          submittedAt: iso(Date.now() - 3_600_000),
          url: 'https://github.com/acme/web/pull/10#pullrequestreview-7',
          author: { __typename: 'User', login: 'gina' },
        },
        { state: 'APPROVED', submittedAt: iso(Date.now() - 60_000), url: null, author: { __typename: 'Bot', login: 'cursor' } },
      ],
      requests: [{ requestedReviewer: { __typename: 'Team', slug: 'web', organization: { login: 'acme' } } }],
    },
  };
  save();
  await nav('Inbox');
  await nav('PRs');
  await page.getByLabel('Active within').selectOption('any');
  await sleep(400);
  const r10 = page.locator('tr[data-pr="acme/web#10"]');
  await r10.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await r10.getByRole('button', { name: 'approved' }).click();
  const pop = r10.getByRole('dialog');
  await pop
    .locator('.rv-group')
    .first()
    .waitFor({ timeout: 5000 })
    .catch(() => {});
  const text = (await pop.textContent()) ?? '';
  await shot('prs-review-chip');
  check(
    'clicking the approved chip shows who approved (newest first, bots marked) and who is still requested',
    text.includes('Approved by') &&
      text.indexOf('cursor') < text.indexOf('gina') &&
      text.includes('bot') &&
      text.includes('Waiting on') &&
      text.includes('acme/web'),
    text.slice(0, 200),
  );
  await page.keyboard.press('Escape');
  await sleep(200);
  check('the reviewers popover closes on Escape', (await r10.getByRole('dialog').count()) === 0);
}

/** A failed refresh reads well: what failed and why, a hint, and the last good list kept. */
export async function failedRefresh({ page, invoke, shot, nav, gh }) {
  const { world, save, statePath } = gh;
  Object.assign(world, JSON.parse(readFileSync(statePath, 'utf8')));
  world.searchFail = 'HTTP 502: Bad Gateway (https://api.github.com/graphql)';
  save();
  await invoke('prs:refresh').catch(() => {});
  await nav('Inbox');
  await nav('PRs');
  await sleep(600);
  const box = page.locator('.poll-error');
  const summary =
    (await box
      .locator('.poll-error-summary')
      .textContent()
      .catch(() => '')) ?? '';
  const all = (await box.textContent().catch(() => '')) ?? '';
  await shot('prs-poll-error');
  check(
    'a failed refresh shows what failed and why (no command line), a fix, and keeps the last good list',
    summary.startsWith('GitHub search "') &&
      summary.includes('HTTP 502: Bad Gateway') &&
      !all.includes('query(') &&
      !all.includes('Command failed') &&
      all.includes('smaller pages') &&
      (await page.locator('table.prs tr[data-pr]').count()) > 0 &&
      (await page.getByText('@me · refresh failed just now', { exact: true }).count()) === 1,
    summary,
  );
  Object.assign(world, JSON.parse(readFileSync(statePath, 'utf8')));
  delete world.searchFail;
  save();
  await invoke('prs:refresh');
  await sleep(500);
  check('the error clears after a good refresh', (await page.locator('.poll-error').count()) === 0);
}
