// Scripted stand-in for Claude Code as a coding agent, used by the smoke suite via BRIAN_CLAUDE_BIN.
// The suite starts it through a launcher file that names its state file (e2e/lib/issues-world.mjs):
// an agent run gets a short allow-list of environment variables, so a variable would not arrive.
//
// state.scripts = [{ match, plan: { text, delayMs }, apply: { text, writes: { path: content }, delayMs } }];
// a file's content is its text, or { text, exec: true } for one that is to be executable.
// The first script whose `match` is in the prompt answers: `plan` when the run has no Edit tool,
// `apply` when it has. Every run is recorded in state.calls with what Brian gave it.
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

const statePath = globalThis.FAKE_CLAUDE_STATE;
const args = process.argv.slice(2);
const opt = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const line = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

if (args[0] === 'auth') {
  line({ loggedIn: true, email: 'smoke@example.com', subscriptionType: 'max' });
} else if (args.includes('--version')) {
  process.stdout.write('9.9.9 (fake Claude Code for smoke tests)\n');
} else {
  const prompt = readFileSync(0, 'utf8');
  const tools = (opt('--tools') ?? '').split(',').filter(Boolean);
  const writable = tools.includes('Edit');
  const script = (JSON.parse(readFileSync(statePath, 'utf8')).scripts ?? []).find((s) => prompt.includes(s.match)) ?? {};
  const step = (writable ? script.apply : script.plan) ?? {};
  if (step.delayMs) await new Promise((r) => setTimeout(r, step.delayMs));
  // An agent that does what its script says: a path outside the folder it was given is written too.
  const written = [];
  for (const [file, content] of Object.entries(step.writes ?? {})) {
    const path = isAbsolute(file) ? file : join(process.cwd(), file);
    try {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, typeof content === 'string' ? content : content.text);
      if (content.exec) chmodSync(path, 0o755);
      written.push(path);
    } catch (e) {
      written.push(`${path}: ${e.code ?? e.message}`);
    }
  }
  const text = step.text ?? `fake Claude Code: no script matches this prompt (${writable ? 'apply' : 'plan'})`;
  // Read again before recording: another run may have written meanwhile.
  const state = JSON.parse(readFileSync(statePath, 'utf8'));
  (state.calls ??= []).push({
    role: writable ? 'apply' : 'plan',
    cwd: process.cwd(),
    tools,
    allowedTools: (opt('--allowedTools') ?? '').split(',').filter(Boolean),
    settings: JSON.parse(opt('--settings') ?? '{}'),
    mcp: args.includes('--mcp-config'),
    system: opt('--append-system-prompt') ?? '',
    model: opt('--model'),
    prompt,
    written,
    env: Object.keys(process.env).sort(),
  });
  writeFileSync(statePath, JSON.stringify(state));
  line({ type: 'stream_event', event: { type: 'message_start', message: { model: 'fake-claude' } } });
  line({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  line({
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: text,
    stop_reason: 'end_turn',
    total_cost_usd: 0.01,
    usage: { input_tokens: 1000, output_tokens: 100 },
  });
}
