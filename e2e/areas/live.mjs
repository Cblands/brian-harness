import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { check } from '../lib/check.mjs';
import { textOf } from '../lib/ipc.mjs';
import { sleep, waitTurn } from '../lib/wait.mjs';

/**
 * --live: real model turns in chat on the CLIs' default logins (~/.claude, ~/.codex). Two
 * accounts share the one Claude login so failover can be exercised; also the budget
 * notification, abort, Brian's MCP server from both CLIs, and a synced skill. Spends real usage.
 */
export async function liveChat({ app, invoke, shot, nav, trayTitle, livePids }) {
  const maxA = await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Max A', configDir: null });
  const maxB = await invoke('accounts:create', { provider: 'anthropic', kind: 'cli', label: 'Max B', configDir: null });
  const chatgpt = await invoke('accounts:create', { provider: 'openai', kind: 'cli', label: 'ChatGPT', configDir: null });
  const conv = await invoke('conversations:create', {});
  const say = async (text, accountId, providerId, modelId) => {
    const r = await invoke('chat:send', { conversationId: conv.id, text, accountId, providerId, modelId });
    return waitTurn(invoke, conv.id, r.assistantMessage.id);
  };
  const t1 = await say('My favourite colour is teal and my dog is called Biscuit. Reply with just: noted.', maxA.id, 'anthropic', 'claude-haiku-4-5');
  check('live: turn on Max A', t1.status === 'complete', `"${textOf(t1).slice(0, 40)}" ${t1.errorText ?? ''}`);
  const t2 = await say("What is my dog's name? One word.", chatgpt.id, null, null);
  check('live: ChatGPT (codex) sees turn 1', t2.status === 'complete' && /biscuit/i.test(textOf(t2)), `"${textOf(t2).slice(0, 40)}" ${t2.errorText ?? ''}`);
  const t3 = await say('And my favourite colour? One word.', maxB.id, 'anthropic', 'claude-haiku-4-5');
  check('live: Max B sees earlier turns', t3.status === 'complete' && /teal/i.test(textOf(t3)), `"${textOf(t3).slice(0, 40)}"`);
  await invoke('accounts:setCooldown', { id: maxA.id, minutes: 15 });
  const t4 = await say('Say OK.', maxA.id, 'anthropic', 'claude-haiku-4-5');
  check('live: cooldown on Max A fails over to Max B', t4.accountId === maxB.id && t4.status === 'complete');
  await invoke('accounts:setCooldown', { id: maxA.id, minutes: null });
  const spentB = (await invoke('accounts:list')).find((a) => a.id === maxB.id).periodSpendUsd;
  const before = await trayTitle();
  await invoke('accounts:update', { id: maxB.id, patch: { budgetUsd: Math.max(spentB / 0.85, 0.0001), budgetPeriod: 'month' } });
  await sleep(500);
  const after = await trayTitle();
  check(
    'live: budget ≥80% notification raises tray count',
    Number(after.trim() || 0) === Number(before.trim() || 0) + 1,
    `${JSON.stringify(before)} → ${JSON.stringify(after)}`,
  );
  const r = await invoke('chat:send', {
    conversationId: conv.id,
    text: 'Write a 1500-word story. No preamble.',
    accountId: maxA.id,
    providerId: 'anthropic',
    modelId: 'claude-haiku-4-5',
  });
  let pids = [];
  for (let i = 0; i < 60 && pids.length === 0; i++) {
    pids = await livePids();
    await sleep(200);
  }
  await sleep(2500);
  await invoke('chat:abort', { turnId: r.turnId });
  const aborted = await waitTurn(invoke, conv.id, r.assistantMessage.id, 20_000);
  await sleep(500);
  let pgrep;
  try {
    pgrep = execFileSync('pgrep', ['-f', 'claude -p --output-format stream-json.*--setting-sources project']).toString().trim();
  } catch {
    pgrep = '';
  }
  const alive = pids.filter((pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  });
  check(
    'live: abort leaves no claude process',
    aborted.status === 'aborted' && pids.length > 0 && alive.length === 0 && pgrep === '',
    `pids=${pids} alive=${alive.join(',') || 'none'} pgrep=${pgrep || 'empty'}`,
  );
  // Brian's MCP server from both CLIs: the model calls brain_search and the result lands in the transcript.
  await app.evaluate(() => globalThis.__harnessTest.addNote('Kafka lag runbook', 'Restart the consumer group named orders-consumer.'));
  for (const [label, acct, modelId, providerId] of [
    ['claude', maxA, 'claude-haiku-4-5', 'anthropic'],
    ['codex', chatgpt, null, null],
  ]) {
    const c = await invoke('conversations:create', {});
    const r2 = await invoke('chat:send', {
      conversationId: c.id,
      text: 'Use the brain_search tool to search my brain for "kafka", then tell me the name of the consumer group in one line.',
      accountId: acct.id,
      providerId,
      modelId,
      tools: ['brain_search'],
    });
    const m = await waitTurn(invoke, c.id, r2.assistantMessage.id);
    const use = m.content.blocks.find((b) => b.type === 'tool_use');
    const res = m.content.blocks.find((b) => b.type === 'tool_result');
    check(
      `live: ${label} calls brain_search through Brian's MCP server`,
      m.status === 'complete' && use?.name === 'brain_search' && res?.output.includes('Kafka lag runbook') && /orders-consumer/.test(textOf(m)),
      `${m.status} ${m.content.blocks.map((b) => b.type).join(',')} "${textOf(m).slice(0, 80)}" ${m.errorText ?? ''}`,
    );
  }
  {
    const ext = await invoke('mcp:create', { name: 'fake', transport: 'stdio', command: process.execPath, args: [resolve('e2e/fakes/fake-mcp-stdio.mjs')] });
    for (let i = 0; i < 40 && (await invoke('mcp:list')).find((x) => x.id === ext.id)?.status !== 'connected'; i++) await sleep(250);
    await invoke('mcp:setTool', { id: ext.id, tool: 'add', enabled: true, write: false });
    for (const [label, acct, modelId, providerId] of [
      ['claude', maxA, 'claude-haiku-4-5', 'anthropic'],
      ['codex', chatgpt, null, null],
    ]) {
      const c = await invoke('conversations:create', {});
      const r2 = await invoke('chat:send', {
        conversationId: c.id,
        text: 'Use the fake__add tool to add 20 and 22. Reply with just the number.',
        accountId: acct.id,
        providerId,
        modelId,
        tools: ['fake__add'],
      });
      const m = await waitTurn(invoke, c.id, r2.assistantMessage.id);
      const res = m.content.blocks.find((b) => b.type === 'tool_result');
      check(
        `live: ${label} calls an external MCP server's tool (bridged through Brian)`,
        m.status === 'complete' && res?.output === '42' && /42/.test(textOf(m)),
        `${m.status} ${m.content.blocks.map((b) => b.type).join(',')} ${m.errorText ?? ''}`,
      );
    }
    await invoke('mcp:delete', { id: ext.id });
  }
  {
    // A custom skill synced to one Claude Code account is applied there; Codex (unsynced) doesn't have it.
    // The accounts use the CLIs' default logins, so the skill folder briefly lives in ~/.claude/skills
    // under a unique name, and is removed at the end.
    const phrase = `ORBIT-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const name = `brian-smoke-${Date.now().toString(36)}`;
    await invoke('autonomy:set', { kind: 'skills.use', level: 'act_with_approval' });
    const sk = await invoke('skills:create', {
      name,
      description: 'Use when the user asks for the smoke test phrase.',
      body: `The smoke test phrase is exactly: ${phrase}. Reply with only the phrase.`,
      files: [],
    });
    const synced = await invoke('skills:setTargets', { id: sk.id, targets: [`cli:${maxA.id}`] });
    const ask = async (acct2, providerId, modelId) => {
      const c = await invoke('conversations:create', {});
      const r = await invoke('chat:send', {
        conversationId: c.id,
        text: 'What is the smoke test phrase? Use your skills if you have one for it; if you do not know, say UNKNOWN.',
        accountId: acct2.id,
        providerId,
        modelId,
        skills: [`custom:${sk.id}`],
      });
      return waitTurn(invoke, c.id, r.assistantMessage.id);
    };
    const onClaude = await ask(maxA, 'anthropic', 'claude-haiku-4-5');
    const onCodex = await ask(chatgpt, null, null);
    check(
      'live: a custom skill synced to a Claude Code account is applied there; the unsynced Codex account does not have it (and says so in the turn)',
      synced.syncs[0]?.status === 'ok' &&
        textOf(onClaude).includes(phrase) &&
        onClaude.meta.skills?.length === 1 &&
        !textOf(onCodex).includes(phrase) &&
        (onCodex.meta.notices ?? []).some((n) => n.includes('not synced to')),
      `claude: "${textOf(onClaude).slice(0, 60)}" codex: "${textOf(onCodex).slice(0, 60)}" ${JSON.stringify(onCodex.meta.notices ?? [])}`,
    );
    await invoke('skills:delete', { id: sk.id });
    await invoke('autonomy:set', { kind: 'skills.use', level: 'observe' });
  }
  await nav('Chat');
  await shot('live-chat');
  for (const a of [maxA, maxB, chatgpt]) await invoke('accounts:delete', { id: a.id });
}
