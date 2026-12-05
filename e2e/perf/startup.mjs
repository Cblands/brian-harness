// Measures how long the app takes to put its window on screen.
//
//   npm run build && node e2e/perf/startup.mjs [launches=7]
//
// It starts the built app on a throwaway profile (under out-smoke/perf/), reads three times from
// the window and quits, `launches` times over, and prints the median of each time in milliseconds
// since the process was started:
//
//   pageStart      the window exists and its page has started to load
//   firstPaint     the page has painted something (first contentful paint)
//   contentPaint   the page has painted its main content (largest contentful paint)
//
// The first launch creates the profile and its database and is reported apart. The app is started
// directly, not through Playwright, which holds an app back until it has attached. The times are
// read over the Chromium debugging port. docs/testing.md has the numbers it gave when it was
// written.
import { spawn } from 'node:child_process';
import { mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const electron = createRequire(import.meta.url)('electron');
const profile = resolve('out-smoke/perf/profile-startup');
const LAUNCHES = Number(process.argv[2] ?? 7);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Runs an expression in the page and resolves to its value. */
function evaluate(wsUrl, expression) {
  return new Promise((done, fail) => {
    const ws = new WebSocket(wsUrl);
    ws.onerror = () => fail(new Error('could not reach the page'));
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression, awaitPromise: true, returnByValue: true } }));
    ws.onmessage = (m) => {
      const reply = JSON.parse(m.data);
      if (reply.id !== 1) return;
      ws.close();
      if (reply.error || reply.result.exceptionDetails) fail(new Error(JSON.stringify(reply.error ?? reply.result.exceptionDetails)));
      else done(reply.result.result.value);
    };
  });
}

/** In the page: waits until the main content has been painted and stays painted, then reports the page's times. */
const PAGE_TIMES = `new Promise((done) => {
  let content = 0;
  new PerformanceObserver((list) => {
    for (const e of list.getEntries()) content = Math.max(content, e.startTime);
  }).observe({ type: 'largest-contentful-paint', buffered: true });
  const wait = () => {
    const paint = performance.getEntriesByName('first-contentful-paint')[0];
    if (paint && content && document.querySelector('nav.nav') && performance.now() - content > 1500)
      done({ origin: performance.timeOrigin, firstPaint: paint.startTime, contentPaint: content });
    else setTimeout(wait, 100);
  };
  wait();
})`;

async function launch() {
  const env = { ...process.env, BRIAN_USER_DATA: profile, BRIAN_TEST: '1', BRIAN_ONBOARDING: 'skip' };
  delete env.ELECTRON_RUN_AS_NODE;
  const started = Date.now();
  const child = spawn(electron, ['--remote-debugging-port=0', resolve('out/main/index.js')], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  try {
    const port = await new Promise((done, fail) => {
      let err = '';
      child.stderr.on('data', (d) => {
        err += d;
        const m = /DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//.exec(err);
        if (m) done(Number(m[1]));
      });
      child.on('exit', () => fail(new Error(`the app exited before it opened a debugging port:\n${err}`)));
    });
    let page;
    for (let n = 0; n < 200 && !page; n++) {
      const targets = await fetch(`http://127.0.0.1:${port}/json/list`).then((r) => r.json());
      page = targets.find((t) => t.type === 'page' && !t.url.includes('#popover') && !t.url.startsWith('about:'));
      if (!page) await sleep(50);
    }
    if (!page) throw new Error('the app opened no window');
    // The page can still be on its way from the blank page to the app's when this attaches: ask again.
    let t;
    for (let n = 0; n < 20 && !t; n++) t = await evaluate(page.webSocketDebuggerUrl, PAGE_TIMES).catch(() => sleep(100));
    if (!t) throw new Error('the page gave no times');
    return { pageStart: t.origin - started, firstPaint: t.origin + t.firstPaint - started, contentPaint: t.origin + t.contentPaint - started };
  } finally {
    const exited = new Promise((r) => child.on('exit', r));
    child.kill('SIGTERM');
    await Promise.race([exited, sleep(5000).then(() => child.kill('SIGKILL'))]);
  }
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const round = (t) => Object.fromEntries(Object.entries(t).map(([k, v]) => [k, Math.round(v)]));

rmSync(profile, { recursive: true, force: true });
mkdirSync(profile, { recursive: true });
console.log(JSON.stringify({ launch: 'first, new profile', ...round(await launch()) }));
const runs = [];
for (let n = 0; n < LAUNCHES; n++) runs.push(await launch());
console.log(
  JSON.stringify({
    launch: `median of ${LAUNCHES}`,
    pageStart: Math.round(median(runs.map((r) => r.pageStart))),
    firstPaint: Math.round(median(runs.map((r) => r.firstPaint))),
    contentPaint: Math.round(median(runs.map((r) => r.contentPaint))),
  }),
);
