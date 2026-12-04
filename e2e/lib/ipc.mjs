// Small helpers over what the app returns through IPC.

/** The text of a chat message, without its tool blocks. */
export const textOf = (m) =>
  m.content.blocks
    .filter((b) => b.type === 'text')
    .map((b) => b.text)
    .join('');

/** An error's own message, without the wrapper Electron puts around a rejected IPC call. */
export const errText = (e) => String(e.message ?? e).replace(/^[\s\S]*?Error: /, '');

/**
 * The inbox with each one-row-per-PR item expanded into its events (sourceKind/title/tier of
 * each event, the row's id, prId, target and actions), so checks can look for a kind of event.
 */
export async function flatInbox(invoke) {
  return (await invoke('inbox:list')).flatMap((i) =>
    i.events ? i.events.map((e) => ({ ...i, sourceKind: e.kind, title: e.title, body: e.body, tier: e.tier, eventId: e.id })) : [i],
  );
}

/** Sets every GitHub task kind to one autonomy level. */
export async function setGitHubAutonomy(invoke, level) {
  for (const kind of ['github.pr_review_post', 'github.comment_actions', 'github.merge', 'github.close', 'github.push'])
    await invoke('autonomy:set', { kind, level });
}

/** The inbox's PR events, one entry per event. */
export const prInboxItems = async (invoke) => (await flatInbox(invoke)).filter((i) => i.sourceKind.startsWith('pr_'));
