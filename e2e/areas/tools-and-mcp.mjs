import { resolve } from 'node:path';
import { check } from '../lib/check.mjs';
import { textOf } from '../lib/ipc.mjs';
import { reaches, sleep, waitTurn } from '../lib/wait.mjs';

/** Built-in tools in chat on an API account (the OpenAI-compatible Chat Completions tool loop), the Tools chip and the registry. */
export async function chatTools({ app, page, invoke, shot, nav, acct }) {
  await app.evaluate((_e) => globalThis.__harnessTest.addNote('Kafka lag runbook', 'Restart the consumer group, then watch lag for 10 minutes.'));
  const conv = await invoke('conversations:create', {});
  const sent = await invoke('chat:send', {
    conversationId: conv.id,
    text: 'Search my brain for kafka and tell me what it says.',
    accountId: acct.id,
    providerId: 'mockai',
    modelId: 'mock-large',
    tools: ['brain_search'],
  });
  const m = await waitTurn(invoke, conv.id, sent.assistantMessage.id, 30_000);
  const kinds = m.content.blocks.map((b) => b.type).join(',');
  const result = m.content.blocks.find((b) => b.type === 'tool_result');
  check(
    'tools on an API account: brain_search called in-process, result stored, model answers from it',
    m.status === 'complete' &&
      kinds === 'tool_use,tool_result,text' &&
      result?.output.includes('Kafka lag runbook') &&
      textOf(m).startsWith('Brain says:') &&
      (await app.evaluate(() => globalThis.__harnessTest.eventCount('mcp_tool_call'))) === 1,
    `${m.status} ${kinds} "${textOf(m).slice(0, 60)}" ${m.errorText ?? ''}`,
  );
  {
    // The composer's Tools chip (remembered per conversation) and collapsible tool blocks.
    const conv2 = await invoke('conversations:create', { accountId: acct.id, providerId: 'mockai', modelId: 'mock-large' });
    await nav('Chat');
    await page.locator('.convs li', { hasText: 'New chat' }).first().click();
    await sleep(400);
    await page.getByRole('button', { name: /^Tools/ }).click();
    await page.getByRole('dialog', { name: 'Tools' }).locator('label', { hasText: 'brain_search' }).getByRole('checkbox').check();
    await sleep(400);
    const remembered = (await invoke('conversations:get', { id: conv2.id })).conversation.tools;
    await page.keyboard.press('Escape');
    await page.locator('.composer textarea').click();
    await page.locator('.composer textarea').fill('Search my brain for kafka please');
    await page.keyboard.press('Enter');
    await page.locator('details.tool-call[data-tool="brain_search"]').waitFor({ timeout: 15_000 });
    await sleep(600);
    await page.locator('details.tool-call summary').first().click();
    await sleep(200);
    await shot('chat-tools');
    const blockText = await page.locator('details.tool-call').first().textContent();
    check(
      'Tools chip: picked tools are remembered per conversation; the tool call and result show as a collapsible block',
      remembered.join() === 'brain_search' && blockText.includes('Kafka lag runbook') && (await page.getByRole('button', { name: /^Tools · 1/ }).count()) === 1,
      `${remembered.join()} | ${blockText?.slice(0, 80)}`,
    );
  }
  const tools = await invoke('tools:list');
  check(
    'tools:list shows the built-in registry',
    tools.some((t) => t.name === 'web_fetch') && tools.find((t) => t.name === 'brain_put')?.taskKind === 'brain.write',
    tools.map((t) => t.name).join(', '),
  );
}

/**
 * MCP servers: a stdio server with a secret environment value, and a remote server behind OAuth
 * (`fakeOAuth`), including what happens when its token is revoked.
 */
export async function mcpServers({ page, invoke, shot, nav, tab, acct, fakeOAuth }) {
  const ask = async (text, tools) => {
    const conv = await invoke('conversations:create', {});
    const r = await invoke('chat:send', { conversationId: conv.id, text, accountId: acct.id, providerId: 'mockai', modelId: 'mock-large', tools });
    return waitTurn(invoke, conv.id, r.assistantMessage.id, 30_000);
  };
  const stdio = await invoke('mcp:create', {
    name: 'fake',
    transport: 'stdio',
    command: process.execPath,
    args: [resolve('e2e/fakes/fake-mcp-stdio.mjs')],
    env: [{ key: 'FAKE_TOKEN', value: 'smoke-secret', secret: true }],
  });
  let list = [];
  for (let i = 0; i < 40; i++) {
    list = await invoke('mcp:list');
    if (list.find((x) => x.id === stdio.id)?.status === 'connected') break;
    await sleep(250);
  }
  const offered = async (name) => (await invoke('tools:list')).some((t) => t.name === name);
  const startOff = list.find((x) => x.id === stdio.id)?.tools ?? [];
  const hiddenAtFirst = !(await offered('fake__add'));
  for (const tool of ['add', 'env_check']) await invoke('mcp:setTool', { id: stdio.id, tool, enabled: true, write: false });
  check(
    "a new MCP server's tools start off and as writes, whatever the server says about them; one joins the registry when it is turned on",
    startOff.length === 4 && startOff.every((t) => !t.enabled && t.write && t.review === 'new') && hiddenAtFirst && (await offered('fake__add')),
    JSON.stringify(startOff.map((t) => [t.name, t.enabled, t.write, t.review])),
  );
  const addTurn = await ask('Call the fake__add tool with {"a": 20, "b": 22}', ['fake__add']);
  const envTurn = await ask('Call the fake__env_check tool with {}', ['fake__env_check']);
  check(
    'MCP stdio server: connects, its tools join the registry, a chat tool call succeeds, secret env reaches it (never listed)',
    list.find((x) => x.id === stdio.id)?.status === 'connected' &&
      addTurn.content.blocks.find((b) => b.type === 'tool_result')?.output === '42' &&
      envTurn.content.blocks.find((b) => b.type === 'tool_result')?.output === 'FAKE_TOKEN set (12 chars)' &&
      !JSON.stringify(await invoke('mcp:list')).includes('smoke-secret'),
    `${list.find((x) => x.id === stdio.id)?.status} ${textOf(addTurn).slice(0, 40)} | ${textOf(envTurn).slice(0, 40)}`,
  );

  const remote = await invoke('mcp:create', { name: 'remote', transport: 'http', url: fakeOAuth.url });
  // The first connection is refused for want of a login; the banner follows from that.
  await reaches(async () => (await invoke('mcp:list')).find((x) => x.id === remote.id)?.status === 'needs_login', 15_000);
  await nav('Settings');
  await tab('Tools & skills');
  await sleep(500);
  const banner = (await page.getByTestId('mcp-reauth').count()) === 1;
  await shot('settings-mcp-needs-login');
  await page
    .locator('[data-server="remote"]')
    .getByRole('button', { name: /^Log in/ })
    .click();
  let r = null;
  for (let i = 0; i < 40; i++) {
    r = (await invoke('mcp:list')).find((x) => x.id === remote.id);
    if (r?.status === 'connected') break;
    await sleep(250);
  }
  await sleep(300);
  // The checkboxes show what is stored, so each click is followed by a wait for the stored value.
  const card = page.locator('[data-server="remote"]');
  const echoTool = async () => (await invoke('mcp:list')).find((x) => x.id === remote.id)?.tools.find((t) => t.name === 'echo');
  const toReview = await card
    .getByTestId('mcp-review')
    .textContent({ timeout: 5000 })
    .catch(() => null);
  const told = await card
    .locator('tr[data-tool="echo"]')
    .getByTestId('mcp-tool-arguments')
    .locator('pre')
    .textContent({ timeout: 5000 })
    .catch(() => null);
  check('an MCP tool row shows what a model is told about the tool’s arguments', /"text"/.test(told ?? ''), (told ?? 'not shown').slice(0, 80));
  await card.getByLabel('Enable echo').click();
  for (let i = 0; i < 20 && !(await echoTool())?.enabled; i++) await sleep(250);
  await card.getByLabel('echo is a write').click();
  for (let i = 0; i < 20 && (await echoTool())?.write; i++) await sleep(250);
  await sleep(300);
  await shot('settings-mcp');
  const echo = await ask('Call the remote__echo tool with {"text": "over oauth"}', ['remote__echo']);
  check(
    'MCP OAuth server: needs-login banner, Log in completes (discovery, registration, PKCE), tools listed off, a tool turned on in Settings is called',
    banner &&
      r?.status === 'connected' &&
      r.auth?.loggedIn &&
      r.tools.map((t) => t.name).join() === 'echo,create_ticket' &&
      /^2 tools not turned on yet\./.test(toReview ?? '') &&
      echo.content.blocks.find((b) => b.type === 'tool_result')?.output === 'echo: over oauth' &&
      fakeOAuth.stats.registrations === 1,
    `banner=${banner} ${r?.status} ${r?.lastError ?? ''} ${textOf(echo).slice(0, 40)} regs=${fakeOAuth.stats.registrations}`,
  );
  fakeOAuth.revokeAll();
  const revoked = await ask('Call the remote__echo tool with {"text": "after revoke"}', ['remote__echo']);
  await sleep(500);
  const after = (await invoke('mcp:list')).find((x) => x.id === remote.id);
  const reauthItem = (await invoke('inbox:list')).some((i) => i.sourceKind === 'mcp_login');
  check(
    'revoking the token server-side: the tool call fails cleanly, status needs login, re-auth banner and Inbox item, no crash',
    revoked.status === 'complete' &&
      revoked.content.blocks.find((b) => b.type === 'tool_result')?.isError &&
      after?.status === 'needs_login' &&
      reauthItem &&
      (await page.getByTestId('mcp-reauth').count()) === 1,
    `${revoked.status} ${after?.status} inbox=${reauthItem}`,
  );
  await invoke('mcp:login', { id: remote.id });
  for (const it of (await invoke('inbox:list')).filter((x) => x.sourceKind === 'mcp_login')) await invoke('inbox:resolve', { id: it.id });
  await invoke('mcp:delete', { id: remote.id });
  await invoke('mcp:delete', { id: stdio.id });
}
