import { readFileSync } from 'node:fs';
import { check } from '../lib/check.mjs';
import { sleep, waitFor, waitTurn } from '../lib/wait.mjs';

/**
 * Discuss a posted PR review with its reviewer, then Update findings: a new review of the same
 * PR, the posted one untouched and nothing sent to GitHub. Expects the review's page to be open.
 */
export async function prReviewDiscussion({ page, invoke, nav, gh, review: tr }) {
  const { statePath } = gh;
  const mutationsBefore = JSON.parse(readFileSync(statePath, 'utf8')).mutations.length;
  await page.getByRole('button', { name: 'Discuss with the reviewer' }).click();
  let d = null;
  for (let i = 0; i < 40 && !d; i++) {
    await sleep(250);
    d = await invoke('discussions:find', { kind: 'pr_review', refId: tr.id });
  }
  const c = (await invoke('conversations:get', { id: d.conversationId })).conversation;
  const s = await invoke('chat:send', {
    conversationId: d.conversationId,
    text: 'Is the silent return really a problem?',
    accountId: c.defaultAccountId,
    providerId: c.defaultProviderId,
    modelId: c.defaultModelId,
    tools: c.tools,
  });
  await waitTurn(invoke, d.conversationId, s.assistantMessage.id);
  const seeded = (await invoke('conversations:get', { id: d.conversationId })).messages;
  const r = await invoke('discussions:update', { id: d.id });
  const next = (await invoke('prs:getReview', { reviewId: r.version.refId })).review;
  const old = (await invoke('prs:getReview', { reviewId: tr.id })).review;
  check(
    'Discuss a PR review → a short opening linking the review (no diff pasted) on the reviewer, repo tools incl. repo_diff; Update findings → a new review of the PR from the discussion, the posted one untouched, nothing posted',
    seeded[0].role === 'system' &&
      /brain note \w+/.test(seeded[0].content.blocks[0].text) &&
      !seeded[0].content.blocks[0].text.includes('+++ b/') &&
      c.tools.includes('repo_read') &&
      c.tools.includes('repo_diff') &&
      next.id !== tr.id &&
      next.prId === tr.prId &&
      next.status === 'done' &&
      /run: true, discussion: true/.test(next.draft?.body ?? '') &&
      old.postedEvent === 'REQUEST_CHANGES' &&
      JSON.parse(readFileSync(statePath, 'utf8')).mutations.length === mutationsBefore,
    `${next.status} ${next.errorText ?? ''} · ${next.draft?.body ?? '(no draft)'}`,
  );
  await nav('PRs');
}

/**
 * Discuss an alert's investigation with the investigator, then Update findings: a new
 * investigation from the whole discussion, kept local. Expects the alert's drawer to be open.
 */
export async function investigationDiscussion({ page, invoke, shot, a1 }) {
  const invsBefore = (await invoke('alerts:get', { id: a1.id })).investigations;
  const proposalsBefore = (await invoke('proposals:list', {})).length;
  await page.getByRole('button', { name: 'Discuss with the investigator' }).click();
  const disc = await waitFor('the discussion', async () =>
    invoke('discussions:find', { kind: 'investigation', refId: invsBefore.find((i) => i.noteId)?.id ?? '' }),
  );
  await waitFor('the opening message', async () => (await invoke('conversations:get', { id: disc.conversationId })).messages.length > 0);
  const seededConv = await invoke('conversations:get', { id: disc.conversationId });
  const openingText = seededConv.messages[0]?.content.blocks[0]?.text ?? '';
  const reportNote = invsBefore.find((i) => i.noteId)?.noteId;
  check(
    'Discuss opens a chat with one short opening (the report linked as a brain note, not pasted) on the investigator persona, model and tools, with the discussion bar',
    seededConv.messages.length === 1 &&
      seededConv.messages[0].role === 'system' &&
      openingText.includes(`brain note ${reportNote}`) &&
      !openingText.includes('## What the data shows') &&
      openingText.length < 3000 &&
      seededConv.conversation.tools.includes('aws_cli') &&
      (await page.locator('.discussion-bar').count()) === 1 &&
      (await page.getByRole('button', { name: 'Update findings' }).isEnabled()),
    `${seededConv.messages.length} message(s), ${openingText.length} chars, tools ${seededConv.conversation.tools.join(',')}`,
  );
  const discQ = await invoke('chat:send', {
    conversationId: disc.conversationId,
    text: 'Could it be the 14:00 deploy?',
    accountId: seededConv.conversation.defaultAccountId,
    providerId: seededConv.conversation.defaultProviderId,
    modelId: seededConv.conversation.defaultModelId,
    tools: seededConv.conversation.tools,
  });
  await waitTurn(invoke, disc.conversationId, discQ.assistantMessage.id);
  await page.getByRole('button', { name: 'Update findings' }).click();
  const updated = await waitFor(
    'the updated findings',
    async () => {
      const d = await invoke('discussions:find', { kind: 'investigation', refId: disc.refId });
      return d?.versions.length ? d : null;
    },
    30_000,
  );
  const newInv = (await invoke('alerts:get', { id: a1.id })).investigations.find((i) => i.id === updated.versions[0].refId);
  const newNote = newInv?.noteId ? await invoke('notes:get', { id: newInv.noteId }) : null;
  await shot('discussion');
  check(
    'Update findings → a new investigation (trigger discussion) from the whole discussion; the original stays; nothing proposed to OpsGenie',
    newInv?.trigger === 'discussion' &&
      newInv.verdict === 'needs_human' &&
      /run: true, discussion: true/.test(newNote?.body ?? '') &&
      (await invoke('alerts:get', { id: a1.id })).investigations.some((i) => i.id === disc.refId && i.verdict === 'known') &&
      (await invoke('proposals:list', {})).length === proposalsBefore,
    `${newInv?.trigger} ${newInv?.verdict} · ${(newNote?.body ?? '').split('\n')[3] ?? ''}`,
  );
}
