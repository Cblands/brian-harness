import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { check } from '../lib/check.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * Review follow-up on the review posted by draftAndPostReview: its comments are followed as
 * threads, a push and replies are checked, a verified fix is resolved, a drafted reply is
 * posted, and Approve is offered once every thread is settled.
 */
export async function reviewFollowUp({ page, invoke, shot, nav, gh, harnessTest }) {
  const { world, save, statePath } = gh;
  // Everything ships at Observe, so the levels this area needs come from the preset fixture, imported as a teammate's settings would be.
  // The file comes from an open dialog; in a test run the dialog answers with what was queued.
  await harnessTest('pickNext', [resolve('test/fixtures/autonomy-preset.json')]);
  const imp = await invoke('config:import');
  const lv = Object.fromEntries((await invoke('autonomy:list')).map((t) => [t.kind, t.autonomy]));
  // A file's raises are a question of their own, asked by the main process after the import itself.
  const asked = (await harnessTest('confirmations')).slice(-2).map((c) => c.message);
  check(
    "test/fixtures/autonomy-preset.json imports through Settings › General and raises the preset's five kinds, after asking about the raises",
    imp?.summary.autonomy === 5 &&
      asked[0] === 'Import autonomy-preset.json?' &&
      asked[1] === 'Raise 5 autonomy levels as autonomy-preset.json asks?' &&
      lv['github.thread_resolve'] === 'act_and_report' &&
      lv['github.thread_reply'] === 'act_with_approval' &&
      lv['github.pr_approve'] === 'act_with_approval',
    `${JSON.stringify(imp?.summary)} ${asked.join(' | ')}`,
  );
  await invoke('github:setSettings', { followUp: { enabled: true, quietMinutes: 0, dailyCap: 8, reReviewLines: 300 } });
  let v = await invoke('threads:view', { prId: 'acme/web#10' });
  check(
    'posting the review starts following its comments (one thread each, waiting on the author)',
    v.threads.length === 2 && v.threads.every((t) => t.state === 'waiting'),
    v.threads.map((t) => `${t.path}:${t.line} ${t.state}`).join(', '),
  );
  // alice pushes a fix and replies on both threads.
  const st = JSON.parse(readFileSync(statePath, 'utf8'));
  const node = st.prs.find((p) => p.url === 'https://github.com/acme/web/pull/10').id;
  const ths = st.threads[node];
  const say = (t, body) => t.comments.nodes.push({ author: { login: 'alice' }, body, createdAt: new Date().toISOString(), url: `${t.id}-x`, diffHunk: null });
  say(ths[0], 'Good catch: it returns an error now.');
  say(ths[1], 'A test for the nil case is overkill here.');
  Object.assign(world, {
    threads: st.threads,
    mutations: st.mutations,
    heads: { [node]: 'sha2' },
    compare: { 'sha1...sha2': { files: [{ filename: 'src/pay.go', changes: 3 }] } },
  });
  save();
  v = await invoke('threads:checkNow', { prId: 'acme/web#10' });
  const after = JSON.parse(readFileSync(statePath, 'utf8'));
  const fixed = v.threads.find((t) => t.line === 1);
  const push = v.threads.find((t) => t.line !== 1);
  const inbox = (await invoke('inbox:list')).find((i) => i.sourceKind === 'review_threads');
  check(
    'after the push and replies: the verified fix is resolved on GitHub, the pushback needs me with a drafted reply, one Inbox row for the PR',
    fixed?.state === 'resolved' &&
      fixed.resolvedBy === 'brian' &&
      after.mutations.some((m) => m.kind === 'resolve' && m.threadId === ths[0].id) &&
      push?.state === 'needs_you' &&
      push.verdict === 'pushback' &&
      /cheap insurance/.test(push.draft ?? '') &&
      /1 thread need/.test(inbox?.title ?? ''),
    `${fixed?.state}/${fixed?.resolvedBy} ${push?.state}/${push?.verdict} inbox=${inbox?.title}`,
  );
  world.threads = after.threads;
  world.mutations = after.mutations;
  // The Threads page from the PR row's chip: post the drafted reply.
  await nav('PRs');
  await page.getByLabel('Active within').selectOption('any');
  await sleep(400);
  await page.locator('tr[data-pr="acme/web#10"]').getByTestId('followup-chip').click();
  await sleep(600);
  const shown = (await page.getByTestId('pr-threads').count()) === 1 && /Needs you \(1\)/.test((await page.getByTestId('pr-threads').textContent()) ?? '');
  await shot('pr-threads');
  await page.getByRole('button', { name: 'Post reply' }).click();
  await sleep(1200);
  const posted = JSON.parse(readFileSync(statePath, 'utf8'));
  const reply = posted.mutations.find((m) => m.kind === 'reply' && m.threadId === ths[1].id);
  v = await invoke('threads:view', { prId: 'acme/web#10' });
  check(
    'Threads page (from the PR row chip): Post reply sends the draft as me; the thread waits on the author; the Inbox row goes away',
    shown &&
      /cheap insurance/.test(reply?.body ?? '') &&
      v.threads.find((t) => t.line !== 1)?.state === 'waiting' &&
      !(await invoke('inbox:list')).some((i) => i.sourceKind === 'review_threads'),
    `shown=${shown} reply=${reply?.body}`,
  );
  // alice resolves the last thread: everything is settled, and Approve posts a bare approval.
  posted.threads[node][1].isResolved = true;
  Object.assign(world, { threads: posted.threads, mutations: posted.mutations });
  save();
  v = await invoke('threads:checkNow', { prId: 'acme/web#10' });
  await sleep(600);
  const ready = v.readyToApprove && (await page.getByTestId('ready-to-approve').count()) === 1;
  await page.getByTestId('ready-to-approve').getByRole('button', { name: 'Approve' }).click();
  await sleep(1200);
  const fin = JSON.parse(readFileSync(statePath, 'utf8'));
  const approval = fin.mutations.filter((m) => m.kind === 'review').at(-1)?.payload;
  check(
    'every thread settled → Ready to approve; Approve posts a bare approval',
    ready && approval?.event === 'APPROVE' && !approval.body && !(approval.comments ?? []).length,
    JSON.stringify(approval),
  );
  Object.assign(world, { threads: fin.threads, mutations: fin.mutations });
  save();
  // Back to the review the threads came from.
  await page.getByRole('button', { name: 'From your review' }).first().click();
  await sleep(600);
}
