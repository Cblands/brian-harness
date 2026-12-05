// Counts the components React renders when one field of the window's data store changes.
//
//   npm run build && node e2e/perf/store-renders.mjs [changes=20]
//
// On each of a few views it renames a conversation `changes` times. Every rename makes the main
// process push `conversations:changed`, and the window loads the conversation list again, which
// sets one field of the store. A view that does not show conversations should render nothing.
// At the end it makes the same changes with the window closed: a hidden window should be sent
// nothing, and one message when it is opened again.
// The count comes from React itself: the script installs the hook React's developer tools use and
// counts the components that did work in each commit. Like the smoke suite it runs the built app
// on a throwaway profile (under out-smoke/perf/). docs/testing.md has the numbers it gave when it
// was written.
import { join, resolve } from 'node:path';
import { createLauncher } from '../lib/app.mjs';

const outDir = resolve('out-smoke/perf');
const CHANGES = Number(process.argv[2] ?? 20);

/** Runs in the page before React loads. */
function installCounter() {
  const count = { commits: 0, components: 0 };
  const PERFORMED_WORK = 1;
  // Function components, forwardRef and memo: the fibers that run a component's code.
  const COMPONENT_TAGS = new Set([0, 11, 14, 15]);
  const walk = (fiber) => {
    for (let f = fiber; f; f = f.sibling) {
      if (COMPONENT_TAGS.has(f.tag) && f.flags & PERFORMED_WORK) count.components++;
      if (f.child) walk(f.child);
    }
  };
  window.__renders = count;
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onCommitFiberRoot: (_id, root) => {
      count.commits++;
      walk(root.current);
    },
    onCommitFiberUnmount: () => {},
    onPostCommitFiberRoot: () => {},
  };
}

const launch = createLauncher({ outDir });
const { page, invoke, app, nav } = await launch(join(outDir, 'profile-renders'), { wipe: true });
try {
  // Something for the views to show: a provider with models and accounts, and conversations.
  await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: 'http://127.0.0.1:9/v1' });
  for (let m = 0; m < 12; m++)
    await invoke('models:create', {
      provider: 'mockai',
      id: `mock-${m}`,
      displayName: `Mock ${m}`,
      inPrice: 1,
      outPrice: 1,
      cacheReadPrice: null,
      cacheWritePrice: null,
      contextWindow: null,
    });
  for (let a = 0; a < 6; a++) await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: `Mock ${a}` });
  const convs = [];
  for (let c = 0; c < 30; c++) convs.push(await invoke('conversations:create', {}));

  await page.addInitScript(installCounter);
  await page.reload();
  await page.waitForLoadState('domcontentloaded');
  await page.locator('nav.nav').waitFor();

  const settle = () => new Promise((r) => setTimeout(r, 400));
  const measure = async (view) => {
    await settle();
    const before = await page.evaluate(() => ({ ...window.__renders }));
    for (let n = 0; n < CHANGES; n++) {
      await invoke('conversations:update', { id: convs[0].id, patch: { title: `Renamed ${view} ${n}` } });
      await new Promise((r) => setTimeout(r, 60));
    }
    await settle();
    const after = await page.evaluate(() => ({ ...window.__renders }));
    return { view, commits: after.commits - before.commits, componentsPerChange: Math.round((after.components - before.components) / CHANGES) };
  };

  const rows = [];
  for (const view of ['Inbox', 'PRs', 'On-call', 'Usage']) {
    await nav(view);
    rows.push(await measure(view));
  }
  await nav('Settings');
  for (const tab of ['Accounts', 'Autonomy', 'Repos']) {
    await page.getByRole('tab', { name: tab }).click();
    rows.push(await measure(`Settings › ${tab}`));
  }
  await nav('Chat');
  rows.push(await measure('Chat (shows conversations)'));

  // The same changes with the window closed, which hides it. `pushes` is how many "conversations
  // changed" messages reached the page, each of which makes it load the list again.
  await page.evaluate(() => {
    window.__pushes = 0;
    window.harness.on('conversations:changed', () => window.__pushes++);
  });
  const pushes = () => page.evaluate(() => window.__pushes);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close());
  const hidden = await measure('Chat, window closed');
  rows.push({ ...hidden, pushes: await pushes() });
  const before = await page.evaluate(() => ({ ...window.__renders, pushes: window.__pushes }));
  await app.evaluate(({ app: electronApp }) => electronApp.emit('activate'));
  await settle();
  const after = await page.evaluate(() => ({ ...window.__renders, pushes: window.__pushes }));
  rows.push({ view: 'Chat, window opened again', commits: after.commits - before.commits, pushes: after.pushes - before.pushes });
  for (const r of rows) console.log(JSON.stringify(r));
} finally {
  await app.close();
}
