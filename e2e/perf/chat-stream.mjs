// Measures the window's work while one reply streams into a long thread.
//
//   npm run build && node e2e/perf/chat-stream.mjs [turns=40] [chunks=300]
//
// It fills a conversation with `turns` exchanges, opens it, sends one message whose reply arrives in
// `chunks` pieces 15 ms apart, and prints what Chromium spent in the window meanwhile: script,
// layout and style time, and tasks over 50 ms. Like the smoke suite it runs the built app on a
// throwaway profile (under out-smoke/perf/) with a local model server. Run it before and after a change
// to the chat view; docs/testing.md has the numbers it gave when it was written.
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { createLauncher } from '../lib/app.mjs';

const outDir = resolve('out-smoke/perf');
const TURNS = Number(process.argv[2] ?? 40);
const CHUNKS = Number(process.argv[3] ?? 300);

const PARA = [
  '## Section',
  'A paragraph with `inline code`, **bold text** and a [link](https://example.com/docs) in it, long enough to wrap twice in the thread.',
  '',
  '- first point about the change',
  '- second point with `code`',
  '- third point',
  '',
  '```ts',
  'export function add(a: number, b: number): number {',
  '  return a + b;',
  '}',
  '```',
  '',
  '| Name | Value |',
  '| --- | --- |',
  '| alpha | 1 |',
  '| beta | 2 |',
  '',
].join('\n');
const FILL = PARA.repeat(3);
const STREAM = PARA.repeat(8);

const server = createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.url?.endsWith('/models')) {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'mock-large', object: 'model', created: 0, owned_by: 'mock' }] }));
      return;
    }
    const msgs = JSON.parse(body).messages ?? [];
    const last = [...msgs].reverse().find((m) => m.role === 'user');
    const text = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content ?? '');
    res.setHeader('content-type', 'text/event-stream');
    const base = { id: 'c', object: 'chat.completion.chunk', created: 0, model: 'mock-large' };
    const send = (o) => res.write(`data: ${JSON.stringify(o)}\n\n`);
    const done = () => {
      send({ ...base, choices: [], usage: { prompt_tokens: 100, completion_tokens: 100, total_tokens: 200 } });
      res.end('data: [DONE]\n\n');
    };
    if (!text.includes('STREAM')) {
      send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: FILL }, finish_reason: 'stop' }] });
      done();
      return;
    }
    const size = Math.ceil(STREAM.length / CHUNKS);
    let i = 0;
    const tick = setInterval(() => {
      const piece = STREAM.slice(i * size, (i + 1) * size);
      i++;
      if (piece) send({ ...base, choices: [{ index: 0, delta: { role: 'assistant', content: piece }, finish_reason: null }] });
      if (i >= CHUNKS) {
        clearInterval(tick);
        send({ ...base, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
        done();
      }
    }, 15);
    res.on('close', () => clearInterval(tick));
  });
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}/v1`;

const launch = createLauncher({ outDir });
const h = await launch(join(outDir, 'profile-perf'), { wipe: true });
const { page, invoke, app } = h;
try {
  await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: base });
  await invoke('models:create', {
    provider: 'mockai',
    id: 'mock-large',
    displayName: 'Mock Large',
    inPrice: 1,
    outPrice: 1,
    cacheReadPrice: null,
    cacheWritePrice: null,
    contextWindow: null,
  });
  const acct = await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'Mock' });
  const conv = await invoke('conversations:create', { accountId: acct.id, providerId: 'mockai', modelId: 'mock-large' });
  const finished = async () => {
    for (let n = 0; n < 600; n++) {
      const { messages } = await invoke('conversations:get', { id: conv.id });
      const lastMsg = messages[messages.length - 1];
      if (lastMsg && lastMsg.role === 'assistant' && !['pending', 'streaming'].includes(lastMsg.status)) return messages;
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error('turn did not finish');
  };
  for (let t = 0; t < TURNS; t++) {
    await invoke('chat:send', { conversationId: conv.id, text: `fill ${t}`, accountId: acct.id, providerId: 'mockai', modelId: 'mock-large' });
    await finished();
  }
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.locator('nav.nav button', { hasText: /^Chat/ }).first().click();
  await page.locator('.convs li').first().click();
  await page.waitForFunction((n) => document.querySelectorAll('.messages .msg').length >= n, TURNS * 2);
  await new Promise((r) => setTimeout(r, 1500));

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Performance.enable');
  const metrics = async () => Object.fromEntries((await cdp.send('Performance.getMetrics')).metrics.map((m) => [m.name, m.value]));
  await page.evaluate(() => {
    window.__long = { n: 0, ms: 0, max: 0 };
    new PerformanceObserver((list) => {
      for (const e of list.getEntries()) {
        window.__long.n++;
        window.__long.ms += e.duration;
        window.__long.max = Math.max(window.__long.max, e.duration);
      }
    }).observe({ entryTypes: ['longtask'] });
  });
  const before = await metrics();
  const t0 = Date.now();
  await page.locator('.composer textarea').click();
  await page.locator('.composer textarea').fill('STREAM please');
  await page.keyboard.press('Enter');
  await page.waitForFunction((n) => document.querySelectorAll('.messages .msg').length >= n, TURNS * 2 + 2);
  const msgs = await finished();
  await new Promise((r) => setTimeout(r, 500));
  const after = await metrics();
  const long = await page.evaluate(() => window.__long);
  const d = (k) => Math.round((after[k] - before[k]) * 1000);
  console.log(
    JSON.stringify({
      messages: msgs.length,
      chunks: CHUNKS,
      wallMs: Date.now() - t0,
      scriptMs: d('ScriptDuration'),
      layoutMs: d('LayoutDuration'),
      styleMs: d('RecalcStyleDuration'),
      taskMs: d('TaskDuration'),
      longTasks: long.n,
      longTaskMs: Math.round(long.ms),
      longestMs: Math.round(long.max),
    }),
  );
} finally {
  await app.close();
  server.close();
}
