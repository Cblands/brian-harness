import type { TranscriptTurn } from '../backends/types';

/**
 * CLI backends start a fresh session whenever the previous turn was served elsewhere, so
 * the prior conversation is replayed inside the prompt.
 */
export function serializeForCli(history: TranscriptTurn[], prompt: string): string {
  if (history.length === 0) return prompt;
  const body = history.map((t) => `<turn role="${t.role}">\n${t.text}\n</turn>`).join('\n');
  return [
    'The following is the conversation so far, possibly answered by other assistants. Continue it naturally as the assistant.',
    '<conversation_history>',
    body,
    '</conversation_history>',
    '',
    'New user message:',
    prompt,
  ].join('\n');
}
