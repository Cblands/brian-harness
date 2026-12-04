import type { Message, MessageContent } from '@shared/types';
import { messageBodyText } from '../db/repos/index';
import type { TranscriptTurn } from '../backends/types';

/**
 * Reduces stored messages to a provider-neutral, strictly alternating user/assistant
 * transcript. Failed turns are dropped; aborted assistant turns keep their partial text.
 * Consecutive same-role turns (e.g. a user retry after an error) are merged.
 */
export function buildHistory(messages: Message[]): TranscriptTurn[] {
  const turns: TranscriptTurn[] = [];
  for (const m of messages) {
    if (m.role === 'system') continue;
    const ok = m.status === 'complete' || (m.role === 'assistant' && m.status === 'aborted');
    if (!ok) continue;
    let text = transcriptText(m.content).trim();
    if (m.status === 'aborted' && text) text += '\n\n[response interrupted]';
    if (!text) continue;
    const last = turns[turns.length - 1];
    if (last && last.role === m.role) last.text += `\n\n${text}`;
    else turns.push({ role: m.role, text });
  }
  while (turns.length && turns[0]!.role !== 'user') turns.shift();
  // The new prompt is appended by the caller, so history must end on an assistant turn.
  if (turns.length && turns[turns.length - 1]!.role === 'user') turns.pop();
  return turns;
}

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

/**
 * CLI resume is only coherent when the immediately preceding assistant turn was served by
 * the same account and recorded a session id; otherwise other turns are missing from it.
 */
export function resumableSession(messages: Message[], accountId: string): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'assistant') continue;
    if (m.status !== 'complete') return null;
    return m.accountId === accountId && m.backendSessionId ? m.backendSessionId : null;
  }
  return null;
}

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}… (${s.length - n} more characters)` : s);

/**
 * A message as replayable text. Tool calls and results become short bracketed notes, so a
 * later turn on any backend (or after a model switch) still sees what the tools returned.
 */
export function transcriptText(content: MessageContent): string {
  if (!content.blocks.some((b) => b.type === 'tool_use' || b.type === 'tool_result' || b.type === 'file')) return messageBodyText(content);
  return content.blocks
    .map((b) => {
      if (b.type === 'text') return b.text;
      if (b.type === 'tool_use') return `[Called tool ${b.name} with ${cut(JSON.stringify(b.input ?? {}), 500)}]`;
      if (b.type === 'tool_result') return `[Tool result${b.isError ? ' (error)' : ''}: ${cut(b.output, 4000)}]`;
      if (b.type === 'file') return `[File produced: ${b.name}]`;
      return '';
    })
    .filter((t) => t.trim())
    .join('\n\n');
}
