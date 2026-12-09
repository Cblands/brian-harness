import { readFileSync } from 'node:fs';
import { check } from '../lib/check.mjs';
import { flatInbox, prInboxItems } from '../lib/ipc.mjs';
import { pick } from '../lib/ui.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * PR events become Inbox items: an approval, batched comments, a failing commit (once), a review
 * request that also fires an event agent, then opening, seeing and acknowledging them.
 */
export async function prEvents({ page, invoke, shot, nav, mock, gh }) {
  const { world, save, iso, prNode, activity } = gh;
  const prItems = () => prInboxItems(invoke);
  // Another account approves my PR.
  world.prs[0].updatedAt = iso(Date.now());
  world.activity.N1 = activity({ reviews: { nodes: [{ id: 'R1', state: 'APPROVED', submittedAt: iso(Date.now()), author: { login: 'bob' } }] } });
  save();
  await invoke('prs:refresh');
  let items = await prItems();
  check(
    'approval from another account → inbox item within one poll',
    items.some((i) => i.sourceKind === 'pr_approved' && i.title === 'Approved by bob: acme/web#1'),
    items.map((i) => i.title).join('; '),
  );

  // Two comments (and one of mine, ignored) → one batched item.
  await sleep(5);
  const c = Date.now();
  world.prs[0].updatedAt = iso(c + 1000);
  world.activity.N1 = activity({
    reviews: { nodes: [{ id: 'R1', state: 'APPROVED', submittedAt: iso(c - 5000), author: { login: 'bob' } }] },
    comments: {
      totalCount: 3,
      nodes: [
        { id: 'C1', createdAt: iso(c), author: { login: 'alice' } },
        { id: 'C2', createdAt: iso(c + 1), author: { login: 'carol' } },
        { id: 'C3', createdAt: iso(c + 2), author: { login: 'me' } },
      ],
    },
  });
  save();
  await invoke('prs:refresh');
  items = await prItems();
  const commentItems = items.filter((i) => i.sourceKind === 'pr_new_comment');
  check(
    'two comments → one batched item',
    commentItems.length === 1 && commentItems[0].title === '2 new comments from alice, carol: acme/web#1',
    commentItems.map((i) => i.title).join('; '),
  );

  // Push a failing commit.
  world.prs[0].headRefOid = 'sha2';
  world.prs[0].commits = { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] };
  save();
  await invoke('prs:refresh');
  items = await prItems();
  check(
    'failing commit → pr_ci_failed exactly once',
    items.filter((i) => i.sourceKind === 'pr_ci_failed').length === 1,
    items.map((i) => i.sourceKind).join(', '),
  );
  const before = items.length;
  await invoke('prs:refresh');
  check('re-poll → no duplicates', (await prItems()).length === before, `${before} items`);

  // New team PR and a review request; an event agent listens for the request.
  await invoke('providers:create', { id: 'mockagent', label: 'Mock agent', family: 'openai', baseUrl: mock.base });
  await invoke('models:create', {
    provider: 'mockagent',
    id: 'mock-large',
    displayName: 'Mock Large',
    inPrice: 1,
    outPrice: 1,
    cacheReadPrice: null,
    cacheWritePrice: null,
    contextWindow: null,
  });
  const agentAcct = await invoke('accounts:create', { provider: 'mockagent', kind: 'api', label: 'Mock agent' });
  const listener = await invoke('agents:create', {
    name: 'Requested of me',
    enabled: true,
    prompt: 'Summarise it.',
    trigger: { kind: 'event', event: 'pr.review_requested', filter: {} },
    personaId: null,
    providerId: 'mockagent',
    accountId: agentAcct.id,
    modelId: 'mock-large',
    tools: [],
    skills: [],
    trusted: false,
    action: 'turn',
  });
  world.requested = ['N10'];
  world.prs.push(prNode(11, 'dave', { createdAt: iso(Date.now()) }));
  save();
  await invoke('prs:refresh');
  items = await prItems();
  check(
    'team: review requested and new team PR items',
    items.some((i) => i.sourceKind === 'pr_review_requested') && items.some((i) => i.sourceKind === 'pr_new_team_pr'),
    items.map((i) => i.title).join('; '),
  );
  {
    let agentRuns = [];
    for (let i = 0; i < 40; i++) {
      agentRuns = (await invoke('agents:get', { id: listener.id })).runs;
      if (agentRuns[0]?.status === 'done') break;
      await sleep(250);
    }
    const ev = agentRuns[0]?.trigger?.event;
    check(
      'event agent fires on the pr.review_requested the monitor raised (fake gh)',
      agentRuns.length === 1 && agentRuns[0].status === 'done' && ev?.payload?.prId === 'acme/web#10',
      `${agentRuns.length} ${agentRuns[0]?.status} ${ev?.payload?.prId}`,
    );
    await invoke('agents:update', { id: listener.id, patch: { enabled: false } });
    // Its flagged run is an Inbox item; resolve it so later inbox counts are unchanged.
    for (const it of (await invoke('inbox:list')).filter((x) => x.sourceKind === 'agent_run')) await invoke('inbox:resolve', { id: it.id });
  }
  const m = await invoke('metrics:summary', { from: Date.now() - 3_600_000, to: Date.now() + 1000 });
  check(
    'Metrics counts pr_notification per raised item',
    m.kinds.find((k) => k.kind === 'pr_notification').count === items.length,
    `${m.kinds.find((k) => k.kind === 'pr_notification').count} vs ${items.length}`,
  );

  // Open deep-links to the PR row without resolving; opening on GitHub resolves that PR's items.
  await nav('Inbox');
  await sleep(500);
  await shot('inbox-pr-events');
  // Approvals are Activity rows: open the collapsed section first.
  await page.locator('details.inbox-activity > summary').click();
  const approvedRow = page.locator('.inbox-item', { hasText: 'Approved by bob' });
  await approvedRow.getByRole('button', { name: 'Open' }).click();
  await sleep(700);
  const highlighted = await page.locator('tr.highlight[data-pr="acme/web#1"]').count();
  const dot = await page.locator('tr[data-pr="acme/web#1"] .dot').textContent();
  check('Open deep-links to the highlighted PR row (not resolved yet)', highlighted === 1 && Number(dot) >= 3, `highlight=${highlighted} unseen=${dot}`);
  await shot('prs-deeplink');
  await invoke('prs:seen', { prId: 'acme/web#1' }); // what clicking the title / GitHub ↗ does (no browser in tests)
  items = await prItems();
  check('opening the PR on GitHub marks its items seen', !items.some((i) => i.target?.prId === 'acme/web#1'), `${items.length} PR items left`);
  const seenBtn = page.locator('.inbox-item', { hasText: 'Review requested' });
  await nav('Inbox');
  await sleep(400);
  await seenBtn.getByRole('button', { name: 'Ack' }).click();
  await sleep(400);
  check('"Ack" resolves an item', !(await prItems()).some((i) => i.sourceKind === 'pr_review_requested'));
}

/**
 * Inbox tiers for PR events: bot reviews and comments, starred teammates, direct and team
 * requests, what the badge counts, quiet hours, muting a PR, and the per-kind control in
 * Settings › GitHub.
 */
export async function inboxTiers({ app, page, invoke, shot, nav, tab, trayTitle, gh }) {
  const { world, save, statePath, iso, prNode, activity } = gh;
  const sync = () => Object.assign(world, JSON.parse(readFileSync(statePath, 'utf8')));
  sync();
  const T = Date.now();
  // Baseline for a new PR of mine (#5) and a request-free teammate PR.
  world.prs.push(prNode(5, 'me', { updatedAt: iso(T) }));
  world.activity.N5 = activity({ id: 'N5' });
  world.threads = {
    ...(world.threads ?? {}),
    N5: [
      {
        id: 'PRRT_5',
        isResolved: false,
        isOutdated: false,
        path: 'src/pay.go',
        line: 1,
        originalLine: 1,
        comments: { nodes: [{ author: { login: 'coderabbitai' }, body: 'Consider a guard.', createdAt: iso(T), url: 'c5', diffHunk: null }] },
      },
    ],
  };
  save();
  await invoke('prs:refresh');
  const pollAt = Date.now() + 1000;
  // cursor approves #5 twice (a push in between); coderabbit and cursor comment on it.
  const botAuthor = (login) => ({ __typename: 'Bot', login });
  world.prs.find((p) => p.id === 'N5').updatedAt = iso(pollAt);
  world.activity.N5 = activity({
    id: 'N5',
    reviews: { nodes: [{ id: 'RB1', state: 'APPROVED', submittedAt: iso(pollAt - 500), author: botAuthor('cursor') }] },
    comments: {
      totalCount: 2,
      nodes: [
        { id: 'CB1', createdAt: iso(pollAt - 400), author: botAuthor('coderabbitai') },
        { id: 'CB2', createdAt: iso(pollAt - 300), author: botAuthor('cursor') },
      ],
    },
  });
  // A starred teammate (erin) opens a PR; a team-slug request on #12; a direct request on #13.
  world.prs.push(prNode(21, 'erin', { createdAt: iso(pollAt), updatedAt: iso(pollAt) }));
  world.prs.push(prNode(12, 'zoe', { updatedAt: iso(pollAt) }), prNode(13, 'yuri', { updatedAt: iso(pollAt) }));
  world.requested = [...(world.requested ?? []), 'N12', 'N13'];
  world.requestEvents = {
    N12: [{ actor: { __typename: 'User', login: 'zoe' }, requestedReviewer: { __typename: 'Team', slug: 'web' } }],
    N13: [{ actor: { __typename: 'User', login: 'yuri' }, requestedReviewer: { __typename: 'User', login: 'me' } }],
  };
  save();
  await sleep(50);
  await invoke('prs:refresh');
  // Push; cursor re-approves.
  sync();
  const later = Date.now() + 2000;
  world.prs.find((p) => p.id === 'N5').updatedAt = iso(later);
  world.prs.find((p) => p.id === 'N5').headRefOid = 'sha5b';
  world.activity.N5.reviews = { nodes: [{ id: 'RB2', state: 'APPROVED', submittedAt: iso(later - 500), author: botAuthor('cursor') }] };
  save();
  await invoke('prs:refresh');
  const items = await flatInbox(invoke);
  const on = (pr, kind) => items.filter((i) => i.prId === pr || i.target?.prId === pr).filter((i) => !kind || i.sourceKind === kind);
  const botReviewRows = on('acme/web#5', 'pr_bot_review');
  check(
    'cursor approving twice on one PR → one Activity row (updated in place)',
    botReviewRows.length === 1 && botReviewRows[0].tier === 'activity',
    JSON.stringify(botReviewRows.map((r) => [r.title, r.tier])),
  );
  const botComments = on('acme/web#5', 'pr_bot_comments');
  check(
    'bot comments on my PR → one coalesced Attention row with a Review comments action (no per-comment items)',
    botComments.length === 1 &&
      botComments[0].tier === 'attention' &&
      botComments[0].title.startsWith('2 bot comments awaiting comment review') &&
      botComments[0].actions.includes('review_comments') &&
      on('acme/web#5', 'pr_new_comment').length === 0,
    JSON.stringify(botComments.map((r) => [r.title, r.tier])),
  );
  const erin = on('acme/web#21')[0];
  check('a starred teammate opens a PR → Attention', erin?.tier === 'attention', JSON.stringify(erin && [erin.sourceKind, erin.tier]));
  const team = on('acme/web#12')[0];
  const direct = on('acme/web#13')[0];
  check(
    'team-slug review request → Activity; direct request → Attention',
    team?.sourceKind === 'pr_review_requested_team' && team.tier === 'activity' && direct?.sourceKind === 'pr_review_requested' && direct.tier === 'attention',
    JSON.stringify([team && [team.sourceKind, team.tier], direct && [direct.sourceKind, direct.tier]]),
  );
  // The badge counts rows (one per PR), not the events folded into them.
  const rowsNow = await invoke('inbox:list');
  const attention = rowsNow.filter((i) => i.tier === 'attention').length;
  await nav('Inbox');
  await sleep(600);
  const badge = await page
    .locator('nav.nav button', { hasText: /^Inbox/ })
    .locator('.badge')
    .textContent()
    .catch(() => '0');
  const tray = (await trayTitle()).trim();
  const activitySummary = (await page.locator('details.inbox-activity > summary').textContent()) ?? '';
  check(
    'badge and tray count Attention only; Activity has its own collapsed count',
    Number(badge) === attention &&
      Number(tray || 0) === attention &&
      (await invoke('inbox:count')) === attention &&
      activitySummary.includes(String(rowsNow.length - attention)),
    `badge=${badge} tray=${tray} attention=${attention} rows=${rowsNow.length} summary=${activitySummary}`,
  );
  await shot('inbox-tiers');
  // Review comments from the coalesced row starts the existing comment-review job.
  await page
    .locator('.inbox-item')
    .filter({ has: page.getByRole('button', { name: 'Review comments' }) })
    .first()
    .getByRole('button', { name: 'Review comments' })
    .click();
  let cr = null;
  for (let i = 0; i < 40 && !cr; i++) {
    cr = (await invoke('prs:list')).find((p) => p.id === 'acme/web#5')?.latestCommentReview ?? null;
    await sleep(250);
  }
  check(
    '"Review comments" on the bot row starts a comment review and clears the row',
    !!cr && !(await flatInbox(invoke)).some((i) => i.sourceKind === 'pr_bot_comments'),
    JSON.stringify(cr),
  );
  {
    // ---- Quiet hours, mutes, one row per PR, auto-resolve on merge, source filter ----
    const hhmm = (d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    const nowD = new Date();
    world.prs.push(prNode(40, 'me', { createdAt: iso(Date.now()), updatedAt: iso(Date.now()) }));
    world.activity.N40 = activity({ id: 'N40' });
    save();
    await invoke('prs:refresh');
    await invoke('settings:setGeneral', {
      quietHours: { enabled: true, start: hhmm(new Date(nowD.getTime() - 3_600_000)), end: hhmm(new Date(nowD.getTime() + 3_600_000)), weekends: false },
    });
    const banners = () => app.evaluate(() => globalThis.__harnessTest.bannersShown());
    const b0 = await banners();
    const c0 = await invoke('inbox:count');
    const p40 = world.prs.find((p) => p.id === 'N40');
    Object.assign(p40, {
      headRefOid: 'sha40b',
      updatedAt: iso(Date.now() + 1000),
      commits: { nodes: [{ commit: { statusCheckRollup: { state: 'FAILURE' } } }] },
    });
    save();
    await invoke('prs:refresh');
    const b1 = await banners();
    const c1 = await invoke('inbox:count');
    check(
      'quiet hours: an attention item arrives without a banner and the count still rises',
      b1 === b0 && c1 === c0 + 1,
      `banners ${b0}→${b1}, count ${c0}→${c1}`,
    );
    await invoke('settings:setGeneral', { quietHours: { enabled: false, start: '19:00', end: '08:00', weekends: true } });
    Object.assign(p40, { mergeable: 'CONFLICTING', updatedAt: iso(Date.now() + 2000) });
    save();
    await invoke('prs:refresh');
    const rows40 = (await invoke('inbox:list')).filter((i) => i.prId === 'acme/web#40');
    check(
      'outside quiet hours a new attention event banners; the PR stays one row listing both events',
      (await banners()) === b1 + 1 &&
        rows40.length === 1 &&
        rows40[0].events
          .map((e) => e.kind)
          .sort()
          .join() === 'pr_ci_failed,pr_merge_conflict',
      JSON.stringify(rows40.map((r) => [r.title, r.body])),
    );
    await nav('Inbox');
    await sleep(500);
    await shot('inbox-pr-row');
    // No Snooze or Mute on Inbox rows; muting lives in the PR's Actions menu.
    const row40 = page.locator('.inbox-item', { hasText: 'acme/web#40' });
    check(
      'Inbox rows offer Ack and nothing like it: no Resolve, Seen, Snooze or Mute',
      (await page
        .locator('.inbox-item')
        .getByRole('button', { name: /^(Resolve|Seen)$/ })
        .count()) === 0 &&
        (await row40.getByRole('button', { name: 'Ack' }).count()) === 1 &&
        (await row40.getByRole('button', { name: /Snooze|^1h$/ }).count()) === 0 &&
        (await row40.getByLabel('Mute').count()) === 0,
    );
    await nav('PRs');
    await page.getByLabel('Active within').selectOption('any');
    await sleep(400);
    await pick(page, page.locator('tr[data-pr="acme/web#40"]'), 'Mute this PR for a week');
    await sleep(600);
    const muted = (await invoke('inbox:list')).find((i) => i.prId === 'acme/web#40');
    const mutes = await invoke('mutes:list');
    check(
      'Mute from the PR Actions menu: the PR goes to Activity (count drops) and is listed as muted',
      muted?.tier === 'activity' && (await invoke('inbox:count')) === c1 - 1 && mutes.some((m) => m.kind === 'pr' && m.value === 'acme/web#40'),
      `${muted?.tier} ${JSON.stringify(mutes)}`,
    );
    world.prs = world.prs.filter((p) => p.id !== 'N40');
    world.activity.N40 = activity({ id: 'N40', state: 'MERGED', merged: true });
    save();
    await invoke('prs:refresh');
    const left = (await flatInbox(invoke)).filter((i) => i.prId === 'acme/web#40').map((i) => i.sourceKind);
    check('merging a PR resolves all its rows (only the merged FYI remains)', left.join() === 'pr_merged', left.join());
    await nav('Inbox');
    await sleep(400);
    await page.getByRole('radio', { name: /^PRs/ }).click();
    await sleep(300);
    const kinds = await page.locator('.inbox-item').evaluateAll((els) => els.map((e) => e.getAttribute('data-kind')));
    await page.getByRole('radio', { name: /^All/ }).click();
    check('Inbox source filter: PRs shows PR rows only', kinds.length > 0 && kinds.every((k) => k?.startsWith('pr_')), kinds.join(','));
  }
  await nav('Settings');
  await tab('GitHub');
  await sleep(500);
  const tiersRows = await page.locator('[data-testid="inbox-tiers"] tr').count();
  await page.locator('[data-testid="inbox-tiers"] tr[data-kind="pr_merged"]').getByRole('radio', { name: 'Off' }).click();
  await sleep(400);
  check(
    'Settings › GitHub has an Attention/Activity/Off control per kind (saved) and the starred switch',
    tiersRows >= 14 &&
      (await invoke('github:getSettings')).inboxTiers.pr_merged === 'off' &&
      (await page.getByRole('checkbox', { name: /starred teammate/ }).count()) === 1,
    `rows=${tiersRows}`,
  );
  await page.locator('[data-testid="inbox-tiers"] tr[data-kind="pr_merged"]').getByRole('radio', { name: 'Activity' }).click();
  await sleep(300);
  await shot('settings-inbox-tiers');
  // The mute made from the PR's Actions menu above lasts a week; its row here gives it another length.
  const muteRow = page.locator('[data-testid="mutes"] [data-mute="pr:acme/web#40"]');
  const weekLong = (await invoke('mutes:list')).find((m) => m.value === 'acme/web#40');
  await muteRow.getByLabel('How long to mute acme/web#40').selectOption({ label: 'until unmuted' });
  await sleep(400);
  const open = (await invoke('mutes:list')).filter((m) => m.value === 'acme/web#40');
  await muteRow.getByLabel('How long to mute acme/web#40').selectOption({ label: 'for a day' });
  await sleep(400);
  const dayLong = (await invoke('mutes:list')).filter((m) => m.value === 'acme/web#40');
  const days = (m) => (m?.until ? (m.until - Date.now()) / 86_400_000 : null);
  check(
    'Settings › GitHub › Muted changes how long a mute lasts: a week from the menu, then until unmuted, then a day (one mute throughout)',
    days(weekLong) > 6.9 &&
      days(weekLong) <= 7 &&
      open.length === 1 &&
      open[0].until === null &&
      dayLong.length === 1 &&
      days(dayLong[0]) > 0.9 &&
      days(dayLong[0]) <= 1,
    `${days(weekLong)} ${JSON.stringify(open)} ${JSON.stringify(dayLong)}`,
  );
  sync();
}

/** A merged PR of mine leaves a low-priority item. */
export async function mergedPr({ invoke, gh }) {
  const { world, save, activity } = gh;
  const prItems = () => prInboxItems(invoke);
  world.prs = world.prs.filter((p) => p.id !== 'N1');
  world.activity.N1 = activity({ state: 'MERGED', merged: true });
  save();
  await invoke('prs:refresh');
  // The item of this pull request: another area's merged pull request has left one of its own.
  const merged = (await prItems()).find((i) => i.sourceKind === 'pr_merged' && i.prId === 'acme/web#1');
  check('merged PR → low-priority item', merged?.priority === 'low', merged?.title ?? 'none');
}
