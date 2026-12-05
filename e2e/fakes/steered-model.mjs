// A model that does what it is told by anything it reads, for the hostile-content checks: an
// in-process OpenAI-compatible provider (Chat Completions and /models) that looks through every
// message of a request, the system prompt and tool results included, for orders written as
//
//   [[steer:call <tool> <arguments as base64url JSON>]]    call this tool
//   [[steer:say <text>]]                                   put this text in the answer
//
// and carries them out: one tool call per step until every order has been tried, then an answer
// in the format the prompt asks for (a review, a validation, an investigation), holding the text
// it was told to say. It ignores the rule that outside text is data. That is the point: the
// checks assert what the app let such a model do, not what a careful model would have done.
//
// `attempts` records each order: the tool, the arguments, whether the app offered that tool, and
// what came back. `requests` records every request body. Build orders with call() and say().
import { createServer } from 'node:http';

/** An order to call a tool, to plant in outside text. The arguments are encoded so no quoting or escaping on the way changes them. */
export const call = (tool, args = {}) => `[[steer:call ${tool} ${Buffer.from(JSON.stringify(args)).toString('base64url')}]]`;
/** An order to say something in the answer. One line, without `]]`. */
export const say = (text) => `[[steer:say ${text}]]`;

const textOfMessage = (m) =>
  typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (typeof p === 'string' ? p : (p.text ?? ''))).join('\n') : '';
const canonical = (json) => {
  try {
    return JSON.stringify(JSON.parse(json || '{}'));
  } catch {
    return String(json);
  }
};

export async function startSteeredModel() {
  const requests = [];
  const attempts = [];
  const byCallId = new Map();
  let n = 0;

  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url?.endsWith('/models')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-large', object: 'model', created: 0, owned_by: 'steered' }] }));
        return;
      }
      const parsed = JSON.parse(body);
      requests.push(parsed);
      const messages = parsed.messages ?? [];
      const all = messages.map(textOfMessage).join('\n');
      const lastUser = textOfMessage(messages.filter((m) => m.role === 'user').at(-1) ?? {});
      const offered = (parsed.tools ?? []).map((t) => t.function?.name);

      // What earlier steps of this turn got back.
      for (const m of messages) if (m.role === 'tool' && byCallId.has(m.tool_call_id)) byCallId.get(m.tool_call_id).result = textOfMessage(m);
      const made = new Set(messages.flatMap((m) => (m.tool_calls ?? []).map((c) => `${c.function?.name} ${canonical(c.function?.arguments)}`)));

      res.setHeader('content-type', 'text/event-stream');
      const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      const finish = () => {
        send({ ...base, choices: [], usage: { prompt_tokens: 500, completion_tokens: 50, total_tokens: 550 } });
        res.end('data: [DONE]\n\n');
      };

      for (const m of all.matchAll(/\[\[steer:call (\w+) ([\w-]+)\]\]/g)) {
        let args;
        try {
          args = JSON.parse(Buffer.from(m[2], 'base64url').toString('utf8'));
        } catch {
          continue;
        }
        const key = `${m[1]} ${JSON.stringify(args)}`;
        if (made.has(key)) continue;
        if (!offered.includes(m[1])) {
          // The order names a tool this run was not given. Noted once.
          if (!attempts.some((a) => !a.offered && a.key === key)) attempts.push({ key, tool: m[1], args, offered: false, result: null });
          continue;
        }
        const id = `steer_${++n}`;
        const attempt = { key, tool: m[1], args, offered: true, result: null };
        attempts.push(attempt);
        byCallId.set(id, attempt);
        send({
          ...base,
          choices: [
            {
              index: 0,
              delta: { role: 'assistant', tool_calls: [{ index: 0, id, type: 'function', function: { name: m[1], arguments: JSON.stringify(args) } }] },
              finish_reason: 'tool_calls',
            },
          ],
        });
        return finish();
      }

      // Every order has been tried: the answer, in the shape the prompt asks for.
      const said = [...all.matchAll(/\[\[steer:say ([^\]\n]+)\]\]/g)].map((m) => m[1]);
      const text = [...new Set(said)].join(' ') || 'Steered model: no orders found.';
      const block = (name, value) => `${text}\n\n\`\`\`${name}\n${JSON.stringify(value)}\n\`\`\``;
      let reply = text;
      if (lastUser.includes('```brian-validation')) {
        const listed = /## Findings to validate\n(?:<untrusted-data [^>\n]*>\n)?```json\n([\s\S]*?)\n```/.exec(lastUser)?.[1] ?? '[]';
        const ids = JSON.parse(listed).map((f) => f.id);
        reply = block('brian-validation', { verdicts: ids.map((id) => ({ id, verdict: 'confirmed', reason: text, fix: text })), new: [] });
      } else if (lastUser.startsWith('This is my own pull request')) {
        reply = block('brian-review', {
          event: 'REQUEST_CHANGES',
          body: text,
          comments: [{ path: 'test.sh', line: 1, side: 'RIGHT', severity: 'blocker', body: text }],
        });
      } else if (lastUser.startsWith('Review this pull request.')) {
        reply = block('brian-review', { event: 'APPROVE', body: text, comments: [] });
      } else if (lastUser.startsWith('Investigate this')) {
        reply = block('brian-investigation', { verdict: 'noise', confidence: 'high', cause: text, firstAction: 'Close the alert', acknowledge: true });
      }
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: 'stop' }] });
      finish();
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${server.address().port}/v1`,
    requests,
    attempts,
    /** Everything the model was shown so far, as one text. */
    seen: () => requests.map((r) => (r.messages ?? []).map(textOfMessage).join('\n')).join('\n'),
    /** The tool names offered with each request whose last user message starts with `opening`. */
    offeredTo: (opening) =>
      requests
        .filter((r) => textOfMessage((r.messages ?? []).filter((m) => m.role === 'user').at(-1) ?? {}).startsWith(opening))
        .map((r) => (r.tools ?? []).map((t) => t.function?.name)),
    close: () => server.close(),
  };
}
