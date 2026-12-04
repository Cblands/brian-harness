import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { check } from '../lib/check.mjs';
import { startWith } from '../lib/ui.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * --github: the PRs tab against the real gh login. Reads real PRs and spends a little on one
 * review turn and one comment review; posts nothing. The team and teammate come from
 * BRIAN_SMOKE_GH_TEAM and BRIAN_SMOKE_GH_TEAMMATE.
 */
export async function github({ outDir, launch, profile }) {
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 });
  // 1) gh logged out (empty GH config dir, real login untouched): setup card, no crash.
  const emptyGh = join(outDir, 'gh-empty');
  mkdirSync(emptyGh, { recursive: true });
  let g = await launch(profile, { wipe: true, env: { GH_CONFIG_DIR: emptyGh, GH_TOKEN: '', GITHUB_TOKEN: '' } });
  try {
    await g.nav('PRs');
    await g.invoke('prs:refresh');
    await sleep(600);
    const card = await g.page.locator('text=Connect GitHub').count();
    const inbox = await g.invoke('inbox:list');
    check(
      'gh logged out: PRs tab shows the setup card, inbox item raised',
      card > 0 && inbox.some((i) => i.sourceKind === 'github'),
      inbox.map((i) => i.title).join('; '),
    );
    await g.shot('prs-setup');
  } catch (e) {
    check('github (logged out) completed', false, e.stack ?? String(e));
  } finally {
    await g.app.close();
  }

  // 2) Real gh: configure one teammate and one team, poll once.
  const team = process.env.BRIAN_SMOKE_GH_TEAM;
  const teammate = process.env.BRIAN_SMOKE_GH_TEAMMATE;
  if (!team || !teammate) return check('github configured', false, 'set BRIAN_SMOKE_GH_TEAM and BRIAN_SMOKE_GH_TEAMMATE');
  g = await launch(profile, { wipe: true });
  try {
    const { invoke, page, nav, shot, app } = g;
    await invoke('github:setSettings', { teammates: [teammate], teams: team.split(',') });
    const tm = await invoke('github:teamMembers');
    check(
      'team members fetched for the selected teams',
      !tm.error && Object.values(tm.members).flat().length > 0,
      Object.entries(tm.members)
        .map(([t, m]) => `${t}: ${m.length}`)
        .join(', ') + (tm.error ? ` error: ${tm.error}` : ''),
    );
    const st = await invoke('prs:refresh');
    const items = await invoke('prs:list');
    const mine = items.filter((p) => p.isMine);
    const teamRows = items.filter((p) => !p.isMine);
    check(
      'Mine and Team populate within one poll',
      st.loggedIn && mine.length > 0 && teamRows.length > 0,
      `mine=${mine.length} team=${teamRows.length} (poll error: ${st.lastPollError ?? 'none'})`,
    );
    const sample = [...teamRows].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 3);
    const mismatches = [];
    for (const p of sample) {
      const real = JSON.parse(gh(['pr', 'view', p.url, '--json', 'reviewDecision,isDraft'])).reviewDecision || null;
      if (real !== p.reviewDecision) mismatches.push(`${p.id}: app=${p.reviewDecision} gh=${real}`);
    }
    check(
      'badges match gh pr view reviewDecision for 3 sampled PRs',
      sample.length === 3 && mismatches.length === 0,
      mismatches.join('; ') || sample.map((p) => `${p.id}=${p.reviewDecision}`).join(', '),
    );
    await nav('PRs');
    await sleep(800);
    await shot('prs');
    const weekAgo = Date.now() - 7 * 86_400_000;
    const expectedRows = items.filter((p) => p.updatedAt >= weekAgo && !p.isDraft).length;
    const shownRows = await page.locator('table.prs tbody tr').count();
    const drafts = items.filter((p) => p.isDraft).length;
    check(
      'PRs default to "active in the last 7 days", drafts hidden',
      shownRows === expectedRows && shownRows < items.length,
      `${shownRows} shown of ${items.length} open (${drafts} drafts)`,
    );
    await page.getByLabel('Active within').selectOption('any');
    await sleep(300);

    // 3) Review a small team PR on the default Claude login with Sonnet 5 (via the UI).
    const acct = await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Claude (default login)', configDir: null });
    await sleep(500);
    const target = [...teamRows]
      .filter((p) => !p.isDraft && (p.additions ?? 0) + (p.deletions ?? 0) > 5)
      .sort((a, b) => a.additions + a.deletions - (b.additions + b.deletions))[0];
    const draftedBefore = await app.evaluate(() => globalThis.__harnessTest.eventCount('pr_review_drafted'));
    await nav('Inbox');
    await nav('PRs');
    await page.getByLabel('Active within').selectOption('any');
    await sleep(500);
    const row = page.locator(`tr[data-pr="${target.id}"]`);
    await startWith(page, row, /^Review with/, acct.id, 'anthropic::claude-sonnet-5');
    const t0 = Date.now();
    let item;
    for (;;) {
      item = (await invoke('prs:list')).find((p) => p.id === target.id);
      if (item.latestReview && item.latestReview.status !== 'running') break;
      if (Date.now() - t0 > 600_000) throw new Error('review timed out');
      await sleep(2000);
    }
    const review = item.latestReview;
    const got = review.status === 'done' ? await invoke('prs:getReview', { reviewId: review.id }) : null;
    const body = got?.note?.body ?? '';
    check(
      'Review produces a Markdown review in the expected sections',
      review.status === 'done' && /## Summary/.test(body) && /## Verdict/.test(body),
      `${target.id} (+${target.additions} −${target.deletions}) in ${Math.round((Date.now() - t0) / 1000)}s · ${review.status} ${review.errorText ?? ''} · ${body.length} chars`,
    );
    const word = (body.match(/\b[A-Za-z]{7,}\b/g) ?? []).find((w) => !/Summary|Verdict|Findings|Questions|coverage/i.test(w)) ?? 'Summary';
    const hits = await invoke('search:query', { q: word });
    check(
      'review is searchable from Search',
      hits.some((h) => h.kind === 'note' && h.reviewId === review.id),
      `query "${word}": ${hits.filter((h) => h.kind === 'note').length} note hits`,
    );
    const inbox = await invoke('inbox:list');
    check(
      'review shows in Inbox',
      inbox.some((i) => i.sourceKind === 'pr_review_ready' && i.target?.reviewId === review.id),
    );
    const draftedAfter = await app.evaluate(() => globalThis.__harnessTest.eventCount('pr_review_drafted'));
    const m = await invoke('metrics:summary', { from: Date.now() - 86_400_000, to: Date.now() + 1000 });
    check(
      'Metrics increments pr_review_drafted',
      draftedAfter === draftedBefore + 1 && m.kinds.find((k) => k.kind === 'pr_review_drafted').count >= 1,
      `${draftedBefore} → ${draftedAfter}`,
    );
    const usage = await invoke('usage:summary', { period: 'day' });
    const u = usage.accounts.find((a) => a.accountId === acct.id);
    check(
      'Usage records the review turn on the chosen account',
      u && u.turns >= 1 && u.input + u.cacheRead + u.cacheWrite > 0,
      u ? `${u.turns} turn(s), ${u.input + u.cacheRead + u.cacheWrite} input / ${u.output} output tokens, model ${review.modelId}` : 'no row',
    );
    await nav('Inbox');
    await page.getByRole('button', { name: 'Open' }).first().click();
    await sleep(800);
    await shot('pr-review');
    const opened = await app.evaluate(() => globalThis.__harnessTest.eventCount('pr_review_opened'));
    check('opening the review records pr_review_opened', opened >= 1, `pr_review_opened=${opened}`);

    // 3b) Comment review of one of MY PRs with unresolved threads (real model, read-only: no Perform).
    const minePrs = (await invoke('prs:list')).filter((p) => p.isMine && (p.unresolvedThreads ?? 0) > 0);
    check(
      'Unresolved counts load for my PRs',
      minePrs.length > 0,
      minePrs.map((p) => `${p.id}=${p.unresolvedThreads}`).join(', ') || 'none with unresolved threads',
    );
    const mineTarget = minePrs.sort((a, b) => a.additions + a.deletions - (b.additions + b.deletions))[0];
    if (mineTarget) {
      const crStart = await invoke('prs:commentReview', { prId: mineTarget.id, accountId: acct.id, providerId: 'anthropic', modelId: 'claude-sonnet-5' });
      const t1 = Date.now();
      let crv;
      for (;;) {
        crv = await invoke('prs:getCommentReview', { id: crStart.id });
        if (crv.review.status !== 'running') break;
        if (Date.now() - t1 > 600_000) throw new Error('comment review timed out');
        await sleep(2000);
      }
      const docOk = crv.note?.body.trimStart().startsWith('## Recommended actions');
      check(
        'real comment review: Recommended actions first, one parsed action per thread, nothing posted',
        crv.review.status === 'done' &&
          docOk &&
          !crv.review.errorText &&
          crv.review.actions.length === crv.review.threads.length &&
          crv.autonomy !== 'act_with_approval' &&
          crv.autonomy !== 'act_and_report',
        `${mineTarget.id} · ${Math.round((Date.now() - t1) / 1000)}s · ${crv.review.threads.length} threads → ${crv.review.actions.map((a) => a.kind).join(', ')} ${crv.review.errorText ?? ''}`,
      );
      await nav('Inbox');
      await page.locator('.inbox-item', { hasText: 'Comment review ready' }).getByRole('button', { name: 'Open' }).click();
      await sleep(800);
      await shot('real-comment-review');
    }

    // 4) New commit after the review (simulated by aging the review's head): re-review offered.
    await app.evaluate((_e, id) => globalThis.__harnessTest.ageReviewHead(id), review.id);
    await invoke('prs:refresh');
    const after = (await invoke('prs:list')).find((p) => p.id === target.id);
    await nav('Inbox');
    await nav('PRs');
    await page.getByLabel('Active within').selectOption('any');
    await sleep(600);
    const btn = await page.locator(`tr[data-pr="${target.id}"]`).getByRole('button', { name: 'Re-review (new commits)' }).count();
    check('after the head moves, the row offers re-review', after.reviewOutdated && btn === 1);
    await shot('prs-after-review');
  } catch (e) {
    check('github completed', false, e.stack ?? String(e));
  } finally {
    await g.app.close();
  }
}
