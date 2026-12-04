import { readFileSync } from 'node:fs';
import { check } from '../lib/check.mjs';
import { setGitHubAutonomy } from '../lib/ipc.mjs';
import { startWith } from '../lib/ui.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * A comment review of my own PR on the mock model: recommended actions for its unresolved
 * threads, Perform gated by autonomy, the reply and resolve sent through the fake gh, and the
 * copyable prompt for a coding agent. Returns the mock account it adds, which the review areas
 * that follow use.
 */
export async function commentReviews({ app, page, invoke, shot, nav, mock, gh }) {
  const { world, save, statePath, iso } = gh;
  world.threads = {
    N1: [
      {
        id: 'PRRT_1',
        isResolved: false,
        isOutdated: false,
        path: 'src/pay.go',
        line: 1,
        originalLine: 1,
        comments: { nodes: [{ author: { login: 'bob' }, body: 'Handle nil?', createdAt: iso(Date.now()), url: 'c1', diffHunk: '@@ -1 +1 @@' }] },
      },
      {
        id: 'PRRT_2',
        isResolved: false,
        isOutdated: false,
        path: 'src/pay.go',
        line: 2,
        originalLine: 2,
        comments: { nodes: [{ author: { login: 'carol' }, body: 'Rename x', createdAt: iso(Date.now()), url: 'c2', diffHunk: null }] },
      },
    ],
  };
  save();
  await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: mock.base });
  await invoke('models:create', {
    provider: 'mockai',
    id: 'mock-large',
    displayName: 'Mock Large',
    inPrice: 1,
    outPrice: 1,
    cacheReadPrice: null,
    cacheWritePrice: null,
    contextWindow: null,
  });
  const mockAcct = await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'Mock' });
  await invoke('prs:refresh');
  let mineRow = (await invoke('prs:list')).find((p) => p.id === 'acme/web#1');
  check('Unresolved column: my PR shows 2 unresolved threads', mineRow.unresolvedThreads === 2, String(mineRow.unresolvedThreads));
  await nav('Inbox');
  await nav('PRs');
  await page.getByLabel('Active within').selectOption('any');
  await sleep(500);
  const unresolvedCell = await page.locator('tr[data-pr="acme/web#1"] .chip.warn', { hasText: /^2$/ }).count();
  const row1 = page.locator('tr[data-pr="acme/web#1"]');
  await startWith(page, row1, /^Review comments with/, mockAcct.id, 'mockai::mock-large');
  for (let i = 0; i < 60; i++) {
    mineRow = (await invoke('prs:list')).find((p) => p.id === 'acme/web#1');
    if (mineRow.latestCommentReview && mineRow.latestCommentReview.status !== 'running') break;
    await sleep(250);
  }
  const cr = await invoke('prs:getCommentReview', { id: mineRow.latestCommentReview.id });
  check(
    'Review comments → doc with Recommended actions at the top, actions parsed',
    unresolvedCell === 1 &&
      cr.review.status === 'done' &&
      cr.note.body.startsWith('## Recommended actions') &&
      !cr.note.body.includes('brian-actions') &&
      cr.review.actions.map((a) => a.kind).join() === 'reply_and_resolve,none',
    `${cr.review.status} ${cr.review.errorText ?? ''} kinds=${cr.review.actions.map((a) => a.kind).join()}`,
  );
  const inboxHasIt = (await invoke('inbox:list')).some((i) => i.sourceKind === 'pr_comment_review_ready');
  check('comment review announced in the Inbox', inboxHasIt);

  await row1.getByRole('button', { name: 'Comment review ready' }).click();
  await sleep(600);
  const gated = await page.getByTestId('autonomy-hint').count();
  check(
    'Perform is hidden while github.comment_actions is at Observe (the default)',
    gated === 1 && (await page.getByRole('button', { name: /^Perform/ }).count()) === 0,
  );
  await shot('comment-review-gated');
  await setGitHubAutonomy(invoke, 'act_with_approval');
  await nav('Inbox');
  await page.locator('.inbox-item', { hasText: 'Comment review ready' }).getByRole('button', { name: 'Open' }).click();
  await sleep(600);
  await page.locator('.action-row[data-thread="T1"] textarea').fill('Added the nil guard on line 1 (thanks!).');
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Perform 1 action' }).click();
  await sleep(1500);
  const after = JSON.parse(readFileSync(statePath, 'utf8'));
  check(
    'Perform posts the edited reply and resolves T1 only (T2 "none" untouched)',
    JSON.stringify(after.mutations) ===
      JSON.stringify([
        { kind: 'reply', threadId: 'PRRT_1', body: 'Added the nil guard on line 1 (thanks!).' },
        { kind: 'resolve', threadId: 'PRRT_1' },
      ]),
    JSON.stringify(after.mutations),
  );
  const done = await invoke('prs:getCommentReview', { id: mineRow.latestCommentReview.id });
  mineRow = (await invoke('prs:list')).find((p) => p.id === 'acme/web#1');
  check(
    'action marked done and the unresolved count drops to 1',
    done.review.actions[0].status === 'done' && mineRow.unresolvedThreads === 1,
    `${done.review.actions[0].status}, unresolved=${mineRow.unresolvedThreads}`,
  );
  await shot('comment-review-done');
  const fixCard = page.locator('[data-testid="fix-prompt"]');
  await fixCard.getByRole('button', { name: 'Copy prompt' }).click();
  await sleep(300);
  const copied = await app.evaluate(({ clipboard }) => clipboard.readText());
  check(
    'comment review offers a copyable coding-agent prompt with the threads, suggestions and validation instructions',
    (await fixCard.count()) === 1 &&
      copied.includes('acme/web#1') &&
      copied.includes('### T2 · src/pay.go:2') &&
      copied.includes('Decide whether the comment is right') &&
      copied.includes('Do not commit or push.'),
    copied.slice(0, 200),
  );
  world.threads = after.threads;
  world.mutations = after.mutations;
  return mockAcct;
}
