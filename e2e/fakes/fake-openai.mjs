#!/usr/bin/env node
// A fake OpenAI-compatible provider for the unit tests and the smoke suite: GET /v1/models lists the
// model ids it was started with (changeable at runtime), POST /v1/chat/completions echoes.
//   node e2e/fakes/fake-openai.mjs [port] [model,model,…]
import { createServer } from 'node:http';

export async function startFakeOpenAI({ port = 0, models = ['fake-small'] } = {}) {
  const state = { models: [...models] };
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url?.endsWith('/models')) {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ object: 'list', data: state.models.map((id) => ({ id, object: 'model', created: 0, owned_by: 'fake' })) }));
        return;
      }
      if (req.url?.endsWith('/chat/completions')) {
        const last = JSON.parse(body || '{}').messages?.at(-1)?.content ?? '';
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: state.models[0] };
        res.write(
          `data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: `fake: ${last}` }, finish_reason: 'stop' }] })}\n\n`,
        );
        res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(404).end();
    });
  });
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${server.address().port}/v1`, state, close: () => server.close() };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const s = await startFakeOpenAI({ port: Number(process.argv[2] ?? 0), models: (process.argv[3] ?? 'fake-small').split(',') });
  console.log(s.base);
}
