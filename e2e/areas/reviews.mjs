import { readFileSync } from 'node:fs';
import { check } from '../lib/check.mjs';
import { startWith } from '../lib/ui.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * A review of a teammate's PR on the mock model becomes a proposed GitHub review; the draft is
 * edited and posted through the fake gh, with Post following its autonomy level. Returns the
 * review, which the follow-up and discussion areas build on.
 */
export async function draftAndPostReview({ page, invoke, shot, nav, gh, mockAcct }) {
  const { world, save, statePath } = gh;
  world.diffLines = { 'src/pay.go': [1] };
  save();
  const tr = await invoke('prs:review', { prId: 'acme/web#10', accountId: mockAcct.id, providerId: 'mockai', modelId: 'mock-large' });
  let rv;
  for (let i = 0; i < 60; i++) {
    rv = (await invoke('prs:getReview', { reviewId: tr.id })).review;
    if (rv.status !== 'running') break;
    await sleep(250);
  }
  await nav('Inbox');
  await nav('PRs');
  await page.getByLabel('Active within').selectOption('any');
  await sleep(400);
  await page
    .locator('tr[data-pr="acme/web#10"]')
    .getByRole('button', { name: /Review ready/ })
    .click();
  await sleep(700);
  const panel = page.locator('[data-testid="draft-review"]');
  const docText = await page.locator('.md').first().textContent();
  const fileNote = await panel.locator('[data-comment="C2"]').textContent();
  check(
    'review doc has a Proposed review section: overall comment, inline comments, recommended event; draft JSON not in the doc',
    rv.status === 'done' &&
      (await panel.count()) === 1 &&
      (await panel.locator('.action-row').count()) === 2 &&
      (await panel.getByLabel('Review type').inputValue()) === 'REQUEST_CHANGES' &&
      fileNote.includes('posted as a file comment') &&
      !docText.includes('brian-review'),
    `${rv.status} ${rv.errorText ?? ''} rows=${await panel.locator('.action-row').count()}`,
  );
  await panel.locator('[data-comment="C1"] textarea').fill('Returning silently hides a nil payment. Could this return an error instead?');
  await shot('review-draft');
  {
    // The dial on this button: Observe hides it; Propose only drafts a proposal (no confirm, nothing posted).
    await invoke('autonomy:set', { kind: 'github.pr_review_post', level: 'observe' });
    await sleep(500);
    const hidden = (await panel.getByRole('button', { name: /Post review/ }).count()) === 0 && (await panel.getByTestId('autonomy-hint').count()) === 1;
    await invoke('autonomy:set', { kind: 'github.pr_review_post', level: 'propose' });
    await sleep(500);
    await panel.getByRole('button', { name: /^Propose: post review/ }).click();
    await sleep(800);
    const banner = page.getByTestId('pending-proposal');
    const shown = (await banner.count()) === 1;
    const nothingPosted = !JSON.parse(readFileSync(statePath, 'utf8')).mutations?.some((m) => m.kind === 'review');
    await shot('review-proposed');
    await banner.getByRole('button', { name: 'Reject' }).click();
    await sleep(500);
    const rejected = (await invoke('proposals:list', {})).some((x) => x.taskKind === 'github.pr_review_post' && x.status === 'rejected');
    check(
      'Post review follows the dial: hidden at Observe; at Propose a proposal (banner, nothing posted) that Reject discards',
      hidden && shown && nothingPosted && rejected,
      `${hidden} ${shown} ${nothingPosted} ${rejected}`,
    );
    await invoke('autonomy:set', { kind: 'github.pr_review_post', level: 'act_with_approval' });
    await sleep(500);
  }
  page.once('dialog', (d) => void d.accept());
  await panel.getByRole('button', { name: /^Post review/ }).click();
  await sleep(1500);
  {
    const st = JSON.parse(readFileSync(statePath, 'utf8'));
    const posted = st.mutations.filter((m) => m.kind === 'review');
    const expected = {
      commit_id: 'sha1',
      body: 'Thanks for the guard. One concern about the silent return.',
      event: 'REQUEST_CHANGES',
      comments: [
        { path: 'src/pay.go', line: 1, side: 'RIGHT', body: 'Returning silently hides a nil payment. Could this return an error instead?' },
        { path: 'src/pay.go', subject_type: 'file', body: '**Line 40:** Consider a test for the nil case.' },
      ],
    };
    const after = (await invoke('prs:getReview', { reviewId: tr.id })).review;
    check(
      'Post review (confirmed) sends one GitHub review with the edited inline comment and a file-level fallback; shown as posted',
      posted.length === 1 &&
        posted[0].path === 'repos/acme/web/pulls/10/reviews' &&
        JSON.stringify(posted[0].payload) === JSON.stringify(expected) &&
        after.postedEvent === 'REQUEST_CHANGES' &&
        (await page.getByText('Posted to GitHub as request changes').count()) === 1,
      JSON.stringify(posted),
    );
    world.mutations = st.mutations;
  }
  await shot('review-posted');
  return tr;
}

/** A diff over the inline limit is not sent to the model (the file list and the pr_diff tool are); a review can be posted as a bare approval. */
export async function largeDiffReview({ invoke, mock, gh, mockAcct }) {
  const { world, save, statePath } = gh;
  await invoke('github:setSettings', { inlineDiffChars: 1000 });
  const prUrl = (await invoke('prs:list')).find((p) => p.id === 'acme/web#10')?.url;
  world.diffs = {
    [prUrl]: `diff --git a/src/pay.go b/src/pay.go\n--- a/src/pay.go\n+++ b/src/pay.go\n@@ -1,1 +1,61 @@\n keep\n${Array.from({ length: 60 }, (_, i) => `+line ${i} of a long change to the payments guard`).join('\n')}\n`,
  };
  save();
  const before = mock.requests.length;
  const big = await invoke('prs:review', { prId: 'acme/web#10', accountId: mockAcct.id, providerId: 'mockai', modelId: 'mock-large' });
  let br;
  for (let i = 0; i < 60; i++) {
    br = (await invoke('prs:getReview', { reviewId: big.id })).review;
    if (br.status !== 'running') break;
    await sleep(250);
  }
  const req = mock.requests.slice(before).find((r) => JSON.stringify(r.body?.messages ?? []).includes('Review this pull request.'));
  const sent = JSON.stringify(req?.body?.messages ?? []);
  const tools = (req?.body?.tools ?? []).map((t) => t.function?.name);
  check(
    'a review over the inline-diff limit sends the changed files and the pr_diff tool, not the diff',
    br.status === 'done' &&
      !!req &&
      !sent.includes('+++ b/src/pay.go') &&
      sent.includes('Files in review order:') &&
      sent.includes('pr_diff') &&
      tools.includes('pr_diff'),
    `${br.status} ${sent.length} chars sent, tools ${tools.join(',')}`,
  );
  await invoke('github:setSettings', { inlineDiffChars: 20000 });
  delete world.diffs;
  save();
  // An approval may be posted with no overall comment and no inline comments.
  const posted0 = JSON.parse(readFileSync(statePath, 'utf8')).mutations.filter((m) => m.kind === 'review').length;
  const ap = await invoke('prs:postReview', { reviewId: big.id, event: 'APPROVE', body: '', comments: [] });
  const reviews = JSON.parse(readFileSync(statePath, 'utf8')).mutations.filter((m) => m.kind === 'review');
  const last = reviews.at(-1)?.payload ?? {};
  check(
    'a review can be posted as a bare approval (no overall comment, no inline comments)',
    ap.executed && reviews.length === posted0 + 1 && last.event === 'APPROVE' && !('body' in last) && !(last.comments ?? []).length,
    JSON.stringify({ executed: ap.executed, last }),
  );
  world.mutations = JSON.parse(readFileSync(statePath, 'utf8')).mutations;
}

/** A review that fails: the reason on the row, its log in Processes, and Retry; the table's columns stay put. */
export async function failedReview({ page, invoke, shot, nav, gh, mockAcct }) {
  const { world, save } = gh;
  world.failDiff = ['https://github.com/acme/web/pull/11'];
  save();
  await nav('Inbox');
  await nav('PRs');
  await page.getByLabel('Active within').selectOption('any');
  await sleep(400);
  const colX = () =>
    page.evaluate(
      () =>
        [...document.querySelectorAll('table.prs')].at(-1).querySelectorAll('th').length &&
        [...[...document.querySelectorAll('table.prs')].at(-1).querySelectorAll('th')].map((th) => Math.round(th.getBoundingClientRect().left)),
    );
  const colsBefore = await colX();
  const row11 = page.locator('tr[data-pr="acme/web#11"]');
  await startWith(page, row11, /^Review with/, mockAcct.id, 'mockai::mock-large');
  for (let i = 0; i < 40 && !(await row11.getByText('Review failed').count()); i++) await sleep(250);
  const colsAfter = await colX();
  check(
    'failed review shows "Review failed · why?" in the row, and table columns do not move when the state changes',
    (await row11.getByText('Review failed').count()) === 1 &&
      (await row11.getByRole('button', { name: 'why?' }).count()) === 1 &&
      JSON.stringify(colsBefore) === JSON.stringify(colsAfter),
    `before=${colsBefore} after=${colsAfter}`,
  );
  await shot('prs-review-failed');
  await row11.getByRole('button', { name: 'why?' }).click();
  await sleep(900);
  const failedItem = page.locator('[data-section="Failed"] .proc-item', { hasText: 'Review acme/web#11' }).first();
  const logText =
    (await failedItem
      .locator('.proc-log')
      .textContent()
      .catch(() => '')) ?? '';
  const hintText =
    (await failedItem
      .locator('.proc-hint')
      .textContent()
      .catch(() => '')) ?? '';
  check(
    '"why?" opens Processes at the failed review with its log expanded: steps, the gh error, and a how-to-fix hint',
    logText.split('Fetching the diff').length === 2 &&
      logText.includes('diff exceeded the maximum number of lines') &&
      hintText.includes('cannot be reviewed from its diff'),
    `${logText.slice(0, 300)} | ${hintText}`,
  );
  await shot('processes-failed');
  world.failDiff = [];
  save();
  await failedItem.getByRole('button', { name: 'Retry' }).click();
  let retried;
  for (let i = 0; i < 60; i++) {
    retried = (await invoke('prs:list')).find((p) => p.id === 'acme/web#11').latestReview;
    if (retried && retried.status !== 'running' && retried.status !== 'error') break;
    await sleep(250);
  }
  await sleep(500);
  const doneItem = page.locator('[data-section="Completed"] .proc-item', { hasText: 'Review acme/web#11' }).first();
  await doneItem.getByRole('button', { name: 'Show log' }).click();
  await sleep(600);
  const doneLog = (await doneItem.locator('.proc-log').textContent()) ?? '';
  check(
    'Retry (after fixing the cause) re-runs the same account/model and completes; its log shows the attempt and the draft',
    retried?.status === 'done' && retried.modelId === 'mock-large' && doneLog.includes('Attempt on Mock · mock-large: ok') && doneLog.includes('Draft review:'),
    `${retried?.status} ${doneLog.slice(0, 400)}`,
  );
  await shot('processes-completed');
}
