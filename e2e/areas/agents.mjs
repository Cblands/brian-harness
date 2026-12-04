import { check } from '../lib/check.mjs';
import { sleep } from '../lib/wait.mjs';

/**
 * Agents: the seeded ones, a schedule, a run that asks for attention, stopping a run from
 * Processes, an agent triggered by an event, and the Agents view. --agent-minutes adds an agent
 * on a literal every-minute schedule.
 */
export async function agents({ app, page, invoke, shot, nav, acct, flags }) {
  const common = { personaId: null, providerId: 'mockai', accountId: acct.id, modelId: 'mock-large', tools: [], skills: [], trusted: false, action: 'turn' };
  const seeded = await invoke('agents:list');
  // The built-in brain agents are checked in brain.mjs.
  const examples = seeded.filter((a) => a.seedKey !== 'investigate-alerts' && !a.seedKey?.startsWith('brain-'));
  const brainAgents = seeded.filter((a) => a.seedKey?.startsWith('brain-')).length;
  const investigatorAgent = seeded.find((a) => a.seedKey === 'investigate-alerts');
  check(
    'two example agents are seeded, disabled; the on-call investigator is seeded enabled',
    examples.length === 2 && examples.every((a) => !a.enabled) && investigatorAgent?.enabled === true && investigatorAgent.action === 'investigate',
    seeded.map((a) => `${a.name}${a.enabled ? ' (on)' : ''}`).join(', '),
  );
  // Every 2 seconds (a leading seconds field) stands in for `* * * * *` so the suite stays fast; --agent-minutes adds the literal schedule.
  const tick = await invoke('agents:create', {
    ...common,
    name: 'Tick',
    enabled: true,
    prompt: 'Say what time it is.',
    trigger: { kind: 'cron', expr: '*/2 * * * * *', tz: null },
  });
  let runs;
  for (let i = 0; i < 40; i++) {
    runs = (await invoke('agents:get', { id: tick.id })).runs.filter((r) => r.status === 'done');
    if (runs.length >= 3) break;
    await sleep(250);
  }
  await invoke('agents:update', { id: tick.id, patch: { enabled: false } });
  await sleep(500);
  const tickAgent = (await invoke('agents:get', { id: tick.id })).agent;
  const convo = await invoke('conversations:get', { id: tickAgent.conversationId });
  const finished = (await invoke('agents:get', { id: tick.id })).runs.filter((r) => r.status === 'done').length;
  const replies = convo.messages.filter((m) => m.role === 'assistant' && m.status === 'complete').length;
  const events = await app.evaluate(() => globalThis.__harnessTest.eventCount('agent_run'));
  check(
    'cron agent: ≥3 runs, one assistant message per run in its own conversation, one agent_run event per run',
    finished >= 3 && replies === finished && events === finished && convo.conversation.title === 'Agent: Tick',
    `runs=${finished} messages=${replies} events=${events}`,
  );
  if (flags.agentMinutes) {
    const minute = await invoke('agents:create', {
      ...common,
      name: 'Minute',
      enabled: true,
      prompt: 'Minute check.',
      trigger: { kind: 'cron', expr: '* * * * *', tz: null },
    });
    let done = 0;
    for (let i = 0; i < 220 && done < 3; i++) {
      done = (await invoke('agents:get', { id: minute.id })).runs.filter((r) => r.status === 'done').length;
      await sleep(1000);
    }
    await invoke('agents:update', { id: minute.id, patch: { enabled: false } });
    const msgs = (await invoke('conversations:get', { id: (await invoke('agents:get', { id: minute.id })).agent.conversationId })).messages.filter(
      (m) => m.role === 'assistant',
    ).length;
    check('`* * * * *` agent: 3 runs and 3 messages within ~3 minutes', done >= 3 && msgs === done, `runs=${done} messages=${msgs}`);
    await invoke('agents:delete', { id: minute.id });
  }
  const inboxRow = (await invoke('inbox:list')).find((i) => i.sourceKind === 'agent_run');
  check(
    'a run that flags needs_attention lands in the Inbox, linking to its message',
    !!inboxRow && inboxRow.title === 'Tick: Mock agent flagged this' && inboxRow.target?.view === 'chat',
    inboxRow?.title,
  );

  const slow = await invoke('agents:create', { ...common, name: 'Slow', enabled: true, prompt: 'SLOW-AGENT', trigger: { kind: 'manual' } });
  const run = await invoke('agents:runNow', { id: slow.id });
  await sleep(1200);
  await nav('Processes');
  await sleep(500);
  await shot('processes-agent');
  const item = page.locator('.proc-item', { hasText: 'Agent: Slow' });
  await item.getByRole('button', { name: /^Stop/ }).first().click();
  let stopped;
  for (let i = 0; i < 40; i++) {
    stopped = (await invoke('agents:get', { id: slow.id })).runs.find((r) => r.id === run.id);
    if (stopped?.status === 'stopped') break;
    await sleep(250);
  }
  check('Processes shows the running agent and Stop ends it', stopped?.status === 'stopped', stopped?.status);

  // An event agent fires on a bus event (the GitHub monitor path is covered by --gh-events).
  const onEvent = await invoke('agents:create', {
    ...common,
    name: 'On request',
    enabled: true,
    prompt: 'Summarise the PR.',
    trigger: { kind: 'event', event: 'pr.review_requested', filter: { repos: ['acme/*'] } },
  });
  const ev = {
    name: 'pr.review_requested',
    at: Date.now(),
    key: 'acme/web#7|pr_review_requested|x',
    title: 'Review requested: acme/web#7',
    payload: { prId: 'acme/web#7', repo: 'acme/web', number: 7, prTitle: 'Seven', author: 'dave', labels: [] },
  };
  await app.evaluate((_e, e) => globalThis.__harnessTest.emitEvent(e), ev);
  await app.evaluate((_e, e) => globalThis.__harnessTest.emitEvent(e), ev);
  await app.evaluate((_e, e) => globalThis.__harnessTest.emitEvent(e), { ...ev, key: 'other|x', payload: { ...ev.payload, repo: 'other/repo' } });
  let evRuns = [];
  for (let i = 0; i < 40; i++) {
    evRuns = (await invoke('agents:get', { id: onEvent.id })).runs;
    if (evRuns[0]?.status === 'done') break;
    await sleep(250);
  }
  check(
    'event agent runs once per matching event (duplicate and non-matching repo ignored)',
    evRuns.length === 1 && evRuns[0].status === 'done',
    `${evRuns.length} runs ${evRuns[0]?.status}`,
  );
  await nav('Agents');
  await sleep(500);
  await page.locator('tr[data-agent="Tick"]').getByRole('button', { name: 'Tick' }).click();
  await sleep(500);
  await shot('agents');
  check(
    'Agents view lists agents with the editor and run history',
    (await page.locator('tr[data-agent]').count()) === 6 + brainAgents && (await page.getByTestId('agent-runs').locator('[data-run]').count()) >= 3,
  );
}
