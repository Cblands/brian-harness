// The model for the smoke suite: an in-process OpenAI-compatible provider (Chat Completions,
// /models and /embeddings) that every profile adds as a custom provider with no key. It
// recognises Brian's built-in prompts by their opening words and answers with canned reviews,
// investigations, verdicts and tool calls; anything else is echoed as "Mock reply to: …". It
// always answers as the model mock-large. If the first line of a built-in prompt changes, update
// the matching branch here.
import { createServer } from 'node:http';

const CANNED_COMMENT_REVIEW = [
  '## Recommended actions',
  '| # | File | Comment | Action | Response |',
  '|---|---|---|---|---|',
  '| T1 | src/pay.go:1 | nil case | reply_and_resolve | Added the nil guard on line 1. |',
  '| T2 | src/pay.go:2 | rename | none | — |',
  '',
  '## Findings',
  '### T1 · src/pay.go:1',
  'The diff adds `if p == nil { return }`, which addresses it.',
  '',
  '## Notes',
  'None.',
  '',
  '```brian-actions',
  '[{"thread":"T1","action":"reply_and_resolve","reply":"Added the nil guard on line 1.","rationale":"Guard added in this diff"},{"thread":"T2","action":"none","reply":"","rationale":"Style preference"}]',
  '```',
].join('\n');

const CANNED_REVIEW = [
  '## Summary',
  'Adds a nil guard to payments. Risk **low**.',
  '',
  '## Findings',
  '**should fix** `src/pay.go:1`: the guard returns silently.',
  '',
  '## Verdict',
  '**request changes**: the silent return hides bad input.',
  '',
  '```brian-review',
  JSON.stringify({
    event: 'REQUEST_CHANGES',
    body: 'Thanks for the guard. One concern about the silent return.',
    comments: [
      { path: 'src/pay.go', line: 1, side: 'RIGHT', severity: 'should fix', body: 'Returning silently hides a nil payment; log or return an error?' },
      { path: 'src/pay.go', line: 40, side: 'RIGHT', severity: 'nit', body: 'Consider a test for the nil case.' },
    ],
  }),
  '```',
].join('\n');

/** The pipeline reviewer's answer on the pipeline area's calc.sh PR: the real bug, and a nit for the validator to dismiss. */
const CANNED_PIPELINE_REVIEW = [
  '## Summary',
  '`add` now subtracts. Risk **high**.',
  '',
  '## Findings',
  '**blocker** `calc.sh:1`: add subtracts.',
  '**nit** `calc.sh:1`: terse function body.',
  '',
  '## Verdict',
  '**request changes**',
  '',
  '```brian-review',
  JSON.stringify({
    event: 'REQUEST_CHANGES',
    body: 'add is broken.',
    comments: [
      { path: 'calc.sh', line: 1, side: 'RIGHT', severity: 'blocker', body: 'add() subtracts: $1 - $2 should be $1 + $2.' },
      { path: 'calc.sh', line: 1, side: 'RIGHT', severity: 'nit', body: 'The one-line body is terse.' },
    ],
  }),
  '```',
].join('\n');

/** Starts the mock on a free local port. `requests` records every request, for checks on what the app sent. */
export async function startMockProvider() {
  const requests = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      requests.push({ url: req.url, body: body ? JSON.parse(body) : null });
      if (req.url?.endsWith('/models')) {
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            object: 'list',
            data: [
              { id: 'mock-large', object: 'model', created: 0, owned_by: 'mock' },
              { id: 'mock-small', object: 'model', created: 0, owned_by: 'mock' },
            ],
          }),
        );
        return;
      }
      if (req.url?.endsWith('/embeddings')) {
        // Bag-of-words vectors: texts sharing words point the same way, which is enough for retrieval to rank them.
        const { input } = JSON.parse(body);
        const vec = (t) => {
          const v = new Array(1536).fill(0);
          for (const w of String(t)
            .toLowerCase()
            .split(/\W+/)
            .filter((x) => x.length > 2)) {
            let hsh = 0;
            for (const c of w) hsh = (hsh * 31 + c.charCodeAt(0)) >>> 0;
            v[hsh % 1536] += 1;
          }
          if (!v.some(Boolean)) v[0] = 1;
          return v;
        };
        const texts = Array.isArray(input) ? input : [input];
        res.setHeader('content-type', 'application/json');
        res.end(
          JSON.stringify({
            object: 'list',
            model: 'text-embedding-3-small',
            data: texts.map((t, index) => ({ object: 'embedding', index, embedding: vec(t) })),
            usage: { prompt_tokens: 10 * texts.length, total_tokens: 10 * texts.length },
          }),
        );
        return;
      }
      const parsed = JSON.parse(body);
      const lastUser = parsed.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '';
      const lastMsg = parsed.messages.at(-1);
      if (typeof lastUser === 'string' && lastUser.startsWith('Follow up on the review threads')) {
        // Review follow-up: the first thread was fixed in the push, the second gets pushback and a drafted reply.
        res.setHeader('content-type', 'text/event-stream');
        const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        const labels = [...lastUser.matchAll(/^### (T\d+) /gm)].map((m) => m[1]);
        const verdicts = labels.map((t, i) =>
          i === 0
            ? { thread: t, verdict: 'fixed', note: 'pay.go:1 returns an error for a nil payment now (sha2)', reply: null }
            : {
                thread: t,
                verdict: 'pushback',
                note: 'The author thinks a nil test is overkill',
                reply: 'Fair; it is cheap insurance, but I will not block on it.',
              },
        );
        send({
          ...base,
          choices: [
            { index: 0, delta: { role: 'assistant', content: `Checked.\n\n\`\`\`brian-threads\n${JSON.stringify(verdicts)}\n\`\`\`` }, finish_reason: 'stop' },
          ],
        });
        send({ ...base, choices: [], usage: { prompt_tokens: 600, completion_tokens: 80, total_tokens: 680 } });
        res.end('data: [DONE]\n\n');
        return;
      }
      if (typeof lastUser === 'string' && lastUser.startsWith('Update your findings')) {
        // Update Findings in a discussion: the rewritten report, proving the seeded run and the discussion were in the history.
        res.setHeader('content-type', 'text/event-stream');
        const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        const history = parsed.messages
          .slice(0, -1)
          .map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content)))
          .join('\n');
        // The discussion's opening (system prompt) links the output as a brain note instead of pasting it.
        const sawRun = /brain note \w+/.test(history) && !history.includes('ERROR events in /app/orders'); // linked, not the report's text
        const sawChat = history.includes('Could it be the 14:00 deploy?') || history.includes('Is the silent return really a problem?');
        if (lastUser.includes('brian-review')) {
          // A PR review's discussion: the same review, with the agreed change (run/discussion seen in the body).
          const text = CANNED_REVIEW.replace(
            'Thanks for the guard. One concern about the silent return.',
            `Updated after discussion (run: ${/brain note \w+/.test(history) && !history.includes('Review this pull request.')}, discussion: ${sawChat}).`,
          );
          send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: text }, finish_reason: 'stop' }] });
          send({ ...base, choices: [], usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 } });
          res.end('data: [DONE]\n\n');
          return;
        }
        const report = [
          '**Alert**: P2 DB timeouts on orders-api (updated).',
          '',
          '## What the data shows',
          `- The original run and the discussion were both in view (run: ${sawRun}, discussion: ${sawChat}).`,
          '',
          '## Likely cause',
          '1. The 14:00 deploy halved the DB connection pool (high).',
          '',
          '```brian-investigation',
          JSON.stringify({
            verdict: 'needs_human',
            confidence: 'high',
            cause: 'The 14:00 deploy halved the DB connection pool',
            firstAction: 'Roll back the 14:00 deploy',
            acknowledge: true,
          }),
          '```',
        ].join('\n');
        send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: report }, finish_reason: 'stop' }] });
        send({ ...base, choices: [], usage: { prompt_tokens: 900, completion_tokens: 120, total_tokens: 1020 } });
        res.end('data: [DONE]\n\n');
        return;
      }
      if (typeof lastUser === 'string' && lastUser.startsWith('Investigate this OpsGenie alert')) {
        // The on-call investigator: a log query through AWS, then nr_nrql, then a report citing both.
        res.setHeader('content-type', 'text/event-stream');
        const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        const userAt = parsed.messages.map((m) => m.role).lastIndexOf('user');
        const toolMsgs = parsed.messages.slice(userAt + 1).filter((m) => m.role === 'tool');
        const offered = (parsed.tools ?? []).map((t) => t.function?.name);
        const call = (name, args) =>
          send({
            ...base,
            choices: [
              {
                index: 0,
                delta: {
                  role: 'assistant',
                  tool_calls: [{ index: 0, id: `call_${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }],
                },
                finish_reason: 'tool_calls',
              },
            ],
          });
        const first = (s) => String(s ?? '').split('\n')[0];
        // The AWS CLI first (as the persona says); the SDK tool where the CLI isn't installed.
        // Alerts that name stage read stage (whose fake SSO login has expired); the rest read prod.
        const env = /^- P\d .*\bstage\b/m.test(lastUser) ? 'stage' : 'prod';
        const awsCall = offered.includes('aws_cli')
          ? [
              'aws_cli',
              {
                env,
                args: [
                  'logs',
                  'filter-log-events',
                  '--log-group-name',
                  '/app/orders',
                  '--filter-pattern',
                  'ERROR',
                  '--start-time',
                  String(Date.now() - 3_600_000),
                ],
              },
              `[aws_cli ${env} logs filter-log-events /app/orders, last 60 min]`,
            ]
          : ['cw_filter_logs', { env, logGroup: '/app/orders', pattern: 'ERROR', startMin: 60 }, `[cw_filter_logs ${env} /app/orders, last 60 min]`];
        if (toolMsgs.length === 0 && offered.includes(awsCall[0])) call(awsCall[0], awsCall[1]);
        else if (toolMsgs.length === 1 && offered.includes('nr_nrql'))
          call('nr_nrql', { accountId: 111, nrql: 'SELECT count(*) FROM TransactionError SINCE 30 minutes ago' });
        else {
          const defaultRunbook = lastUser.includes('no specific runbook matched this alert');
          const prev = /\[brain note (\w+)\]/.exec(lastUser)?.[1];
          const report = [
            'Checking logs and NRQL first.',
            `**Alert**: ${first(/^- (P\d .*)$/m.exec(lastUser)?.[1])}`,
            '',
            '## What the data shows',
            `- ${/"message"/.test(String(toolMsgs[0]?.content)) ? `${(String(toolMsgs[0]?.content).match(/"message"/g) ?? []).length} ERROR events in /app/orders` : first(toolMsgs[0]?.content)} ${awsCall[2]}`,
            `- ${first(toolMsgs[1]?.content)} [nr_nrql 111: SELECT count(*) FROM TransactionError SINCE 30 minutes ago]`,
            ...(prev ? [`- Previously: brain note ${prev} saw the same DB timeouts.`] : []),
            '',
            '## Likely cause',
            '1. DB connection pool exhaustion (med).',
            '',
            '## Suggested first action',
            'Check the connection pool size on orders-api.',
            '',
            '## Escalate to',
            defaultRunbook ? 'No one yet: no runbook names an owner.' : 'Orders on-call (from the runbook).',
            '',
            '## Not checked',
            defaultRunbook
              ? '- No runbook matched this alert, so only generic checks ran; no service-specific log groups or dashboards were checked.'
              : '- RDS performance insights (no tool).',
            '',
            '```brian-investigation',
            JSON.stringify({
              verdict: 'known',
              confidence: 'med',
              cause: 'DB connection pool exhaustion',
              firstAction: 'Check the connection pool size',
              acknowledge: true,
            }),
            '```',
          ].join('\n');
          send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: report }, finish_reason: 'stop' }] });
        }
        send({ ...base, choices: [], usage: { prompt_tokens: 1500, completion_tokens: 300, total_tokens: 1800 } });
        res.end('data: [DONE]\n\n');
        return;
      }
      if (lastUser.includes('```brian-validation')) {
        // A pipeline validator: run the repo's tests through Brian's run_tests tool, then judge the findings by the result.
        res.setHeader('content-type', 'text/event-stream');
        const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        if (parsed.tools?.some((t) => t.function?.name === 'run_tests') && lastMsg?.role !== 'tool') {
          send({
            ...base,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_t', type: 'function', function: { name: 'run_tests', arguments: '{}' } }] },
                finish_reason: 'tool_calls',
              },
            ],
          });
        } else {
          const tests = lastMsg?.role === 'tool' ? String(lastMsg.content) : '';
          const failing = /\bexit [1-9]/.test(tests);
          // The findings are wrapped as outside text (one tag line before the JSON block).
          const block = /## Findings to validate\n(?:<untrusted-data [^>\n]*>\n)?```json\n([\s\S]*?)\n```/.exec(lastUser)?.[1] ?? '[]';
          const ids = JSON.parse(block).map((f) => f.id);
          const final = lastUser.includes('changed my pull request to fix');
          const why = tests.split('\n').find((l) => /gave|expected|must/.test(l)) ?? (failing ? 'tests fail' : 'tests pass');
          const verdicts = final
            ? ids.map((id) => ({ id, verdict: failing ? 'confirmed' : 'dismissed', reason: `run_tests: ${why}` }))
            : ids.map((id, i) =>
                i === 0
                  ? { id, verdict: failing ? 'confirmed' : 'dismissed', reason: `run_tests: ${why}`, fix: 'Use $1 + $2.' }
                  : { id, verdict: 'dismissed', reason: 'Style preference only.' },
              );
          send({
            ...base,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', content: `Ran the tests.\n\n\`\`\`brian-validation\n${JSON.stringify({ verdicts, new: [] })}\n\`\`\`` },
                finish_reason: 'stop',
              },
            ],
          });
        }
        send({ ...base, choices: [], usage: { prompt_tokens: 400, completion_tokens: 40, total_tokens: 440 } });
        res.end('data: [DONE]\n\n');
        return;
      }
      const callMatch = /call the (\w+) tool with (\{.*\})/i.exec(lastUser);
      if (parsed.tools?.length && (lastMsg?.role === 'tool' || /search my brain for/i.test(lastUser) || callMatch)) {
        // A real tool loop: first ask for brain_search, then answer from its result.
        res.setHeader('content-type', 'text/event-stream');
        const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
        const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
        if (lastMsg.role === 'tool') {
          send({
            ...base,
            choices: [{ index: 0, delta: { role: 'assistant', content: `Brain says: ${String(lastMsg.content).split('\n')[0]}` }, finish_reason: 'stop' }],
          });
        } else {
          const q = /search my brain for\s+"?(\w+)/i.exec(lastUser)?.[1] ?? 'x';
          const name = callMatch ? callMatch[1] : 'brain_search';
          const args = callMatch ? callMatch[2] : JSON.stringify({ query: q });
          send({
            ...base,
            choices: [
              {
                index: 0,
                delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name, arguments: '' } }] },
                finish_reason: null,
              },
            ],
          });
          send({ ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args } }] }, finish_reason: 'tool_calls' }] });
        }
        send({ ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 } });
        res.end('data: [DONE]\n\n');
        return;
      }
      if (lastUser.includes('SLOW-AGENT')) {
        // Long enough to stop from Processes; ends quietly if the client went away.
        const t = setTimeout(() => res.headersSent || res.end(), 20_000);
        req.on('close', () => clearTimeout(t));
        return;
      }
      const reply = lastUser.includes('```brian-agent')
        ? 'Checked the queue.\n\n```brian-agent\n{"needs_attention": true, "summary": "Mock agent flagged this"}\n```'
        : lastUser.startsWith('This is my own pull request') && !lastUser.includes('SLOW-AGENT')
          ? CANNED_PIPELINE_REVIEW
          : lastUser.startsWith('Recommend an action for each unresolved review thread')
            ? CANNED_COMMENT_REVIEW
            : lastUser.startsWith('Review this pull request.')
              ? CANNED_REVIEW
              : `Mock reply to: ${lastUser}`;
      res.setHeader('content-type', 'text/event-stream');
      const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
      const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: reply }, finish_reason: 'stop' }] });
      send({ ...base, choices: [], usage: { prompt_tokens: 1000, completion_tokens: 200, total_tokens: 1200 } });
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}/v1`, requests, close: () => server.close() };
}
