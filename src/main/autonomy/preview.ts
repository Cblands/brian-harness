/**
 * How a proposal's preview shows what it will write. The preview is what the approval dialog and the
 * Inbox show, and the text often comes from a model that read someone else's words, so a preview
 * carries every line that will be posted: a first line alone would let the rest go out unread.
 */

/** Text that will be written to an outside system, every line of it, marked as a quotation. */
export const quoted = (text: string): string =>
  text
    .trim()
    .split('\n')
    .map((l) => `> ${l}`)
    .join('\n');

/** One item of a preview: what is done, and the whole text that goes with it. */
export function previewItem(head: string, text?: string | null): string {
  const t = text?.trim();
  if (!t) return `- ${head}`;
  return t.includes('\n') ? `- ${head}:\n\n${quoted(t)}\n` : `- ${head}: ${t}`;
}

/**
 * A tool call's arguments as JSON for a preview, shortest values first. The model chose the order
 * it sent them in, and the dialog shows only the start of a long preview: sorted this way, a long
 * argument cannot push a short one, such as a recipient, out of sight.
 */
export function argumentsPreview(input: unknown): string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return JSON.stringify(input, null, 2) ?? 'null';
  const sized = Object.entries(input).map(([k, v]) => [k, v, (JSON.stringify(v) ?? '').length] as const);
  sized.sort((a, b) => a[2] - b[2] || (a[0] < b[0] ? -1 : 1));
  return JSON.stringify(Object.fromEntries(sized.map(([k, v]) => [k, v])), null, 2);
}
