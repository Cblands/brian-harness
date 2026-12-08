import { join } from 'node:path';
import { check } from '../lib/check.mjs';
import { sleep, waitTurn } from '../lib/wait.mjs';

/**
 * The brain on its own profile: sqlite-vec loading, embedding backfill, hybrid search,
 * auto-context in chat, the Brain view, digests, the built-in consolidation and morning-brief
 * agents, Settings › Brain, and trimming a long chat for a small context window.
 */
export async function brain({ outDir, launch, mock }) {
  // Background brain work (digests, episodic notes) is on here: the cheap model is the local mock.
  const h = await launch(join(outDir, 'profile-brain'), { wipe: true, env: { BRIAN_BRAIN_BACKGROUND: '1' } });
  try {
    const { page, invoke, shot, nav, tab } = h;
    await invoke('providers:create', { id: 'mockai', label: 'MockAI', family: 'openai', baseUrl: mock.base });
    const acct = await invoke('accounts:create', { provider: 'mockai', kind: 'api', label: 'MockAI' });
    await invoke('models:create', {
      provider: 'mockai',
      id: 'mock-large',
      displayName: 'Mock Large',
      inPrice: 1,
      outPrice: 1,
      cacheReadPrice: null,
      cacheWritePrice: null,
      contextWindow: 200000,
    });
    const st0 = await invoke('brain:status');
    check(
      'sqlite-vec loads inside the app (vector search available)',
      st0.vector.available && /^v0\./.test(st0.vector.version ?? ''),
      JSON.stringify(st0.vector),
    );
    const save = (kind, title, body) => invoke('brain:noteSave', { id: null, kind, title, body });
    const inv = await save('note', 'P2: checkout errors', 'Likely cause: the payments gateway connection pool was exhausted after a retry storm.');
    await save('service', 'orders-consumer', 'Kafka consumer for orders. Lag alerts mean the payments topic is backed up; a restart is safe.');
    for (let i = 0; i < 6; i++) await save('note', `Filler ${i}`, `Unrelated note number ${i}.`);
    const off = await invoke('brain:search', { query: 'connection pool exhausted' });
    check(
      'with embeddings off, brain search falls back to full text',
      !off.vectors && off.hits[0]?.id === inv.id,
      `${off.vectors} ${off.hits.map((x) => x.title).join(', ')}`,
    );
    await invoke('brain:setSettings', { embeddingAccountId: acct.id });
    let st = await invoke('brain:status');
    const jobs = await invoke('processes:list');
    const backfill = jobs.find((p) => p.kind === 'brain_backfill');
    const deadline = Date.now() + 20_000;
    while ((st.backfillJobId || st.embedded < st.notes) && Date.now() < deadline) {
      await sleep(300);
      st = await invoke('brain:status');
    }
    check(
      'picking an embedding account backfills every note (a Processes job)',
      !!backfill && st.embedded === st.notes && st.notes === 8,
      `${backfill?.title} · ${st.embedded}/${st.notes}`,
    );
    const on = await invoke('brain:search', { query: 'gateway pool exhausted' });
    check(
      'hybrid search finds a phrase only in a note body, in the top 3',
      on.vectors && on.hits.slice(0, 3).some((x) => x.id === inv.id),
      on.hits.map((x) => `${x.title} ${x.similarity?.toFixed(2)}`).join(', '),
    );
    // Auto-context in chat.
    const conv = await invoke('conversations:create', {});
    check('new chats start with auto-context on', conv.autoContext === true);
    const sent = await invoke('chat:send', {
      conversationId: conv.id,
      text: 'Why does the orders-consumer lag alert fire?',
      accountId: acct.id,
      providerId: 'mockai',
      modelId: 'mock-large',
    });
    const m = await waitTurn(invoke, conv.id, sent.assistantMessage.id);
    const req = mock.requests.filter((r) => r.url === '/v1/chat/completions').at(-1);
    const lastUserSent = req?.body?.messages?.filter((x) => x.role === 'user').at(-1)?.content ?? '';
    check(
      'auto-context adds the relevant note after the message and lists it under Context used',
      /## Relevant notes/.test(lastUserSent) && lastUserSent.includes('restart is safe') && m.meta.contextUsed?.some((x) => x.title === 'orders-consumer'),
      (m.meta.contextUsed ?? []).map((x) => x.title).join(', '),
    );
    await nav('Chat');
    await sleep(500);
    const strip = page.getByTestId('context-used').last();
    check('the turn shows a "Context used" strip', /Context used: \d+ note/.test((await strip.textContent()) ?? ''));
    await shot('brain-context-used');
    await page.getByTestId('auto-context').click();
    await sleep(300);
    check(
      'the composer switch turns auto-context off for the conversation',
      (await invoke('conversations:get', { id: conv.id })).conversation.autoContext === false,
    );
    const log = await invoke('brain:contextLog', { limit: 10 });
    check(
      'brain_retrieval is tracked and the Context used log names the note',
      log[0]?.sources.some((x) => x.title === 'orders-consumer'),
      JSON.stringify(log[0]?.sources),
    );
    // The Brain view.
    await nav('Brain');
    await page.getByRole('textbox', { name: 'Search the brain' }).fill('payments gateway');
    await sleep(1200);
    check(
      'Brain › Search lists hits (words and meaning)',
      (await page.getByTestId('brain-hit').count()) > 0 && /Words and meaning/.test((await page.getByTestId('brain-search-mode').textContent()) ?? ''),
    );
    await shot('brain-search');
    await tab('Notes');
    await sleep(400);
    check('Brain › Notes lists notes by kind', (await page.getByTestId('note-row').count()) === 8);
    await tab('Context used');
    await sleep(400);
    check('Brain › Context used shows the retrieval', (await page.getByTestId('context-log-entry').count()) >= 1);
    await tab('Profile');
    check('Brain › Profile hosts the profile editor', (await page.getByTestId('profile-editor').count()) === 1);
    await nav('Settings');
    await tab('Brain');
    await sleep(400);
    check(
      'Settings › Brain shows the extension and embedded counts',
      /sqlite-vec v0\.\S+ · 8 of 8 notes embedded/.test((await page.getByTestId('brain-embed-status').textContent()) ?? ''),
      (await page.getByTestId('brain-embed-status').textContent()) ?? '',
    );
    await shot('settings-brain');
    // Digests (3.2): an agent's runs, summarised by the cheap model (here the mock).
    await invoke('settings:setGeneral', { cheapProviderId: 'mockai', cheapModelId: 'mock-large', cheapModelAccountId: acct.id });
    const ag = await invoke('agents:create', {
      name: 'Digest source',
      enabled: false,
      trigger: { kind: 'manual' },
      prompt: 'Check the queue.',
      personaId: null,
      providerId: 'mockai',
      accountId: acct.id,
      modelId: 'mock-large',
      tools: [],
      skills: [],
      trusted: false,
      action: 'turn',
      context: 'off',
    });
    await invoke('agents:runNow', { id: ag.id });
    for (let i = 0; i < 40 && !(await invoke('agents:runs', { agentId: ag.id })).some((r) => r.status === 'done'); i++) await sleep(250);
    const listed = await invoke('brain:digests');
    const dg = await invoke('brain:refreshDigest', { scope: `agent:${ag.id}` });
    const dnote = dg.noteId ? await invoke('notes:get', { id: dg.noteId }) : null;
    check(
      'a digest is listed for an agent with runs, refreshed by the cheap model, ≤ 300 tokens, and mirrored as a digest note',
      listed.some((x) => x.scope === `agent:${ag.id}` && x.updatedAt === null) &&
        dg.content.length > 0 &&
        dg.tokens <= 320 &&
        dnote?.kind === 'digest' &&
        !dg.stale,
      `${dg.tokens} tokens · ${dnote?.title}`,
    );
    let episodic = [];
    for (let i = 0; i < 40 && !episodic.length; i++) {
      episodic = (await invoke('brain:notes', { kind: 'episodic', limit: 10 })).filter((n) => n.scope === `agent:${ag.id}`);
      if (!episodic.length) await sleep(250);
    }
    check(
      'after the agent run the cheap model wrote what was learned (an episodic note with its scope)',
      episodic.length === 1 && /^Learned: Agent "Digest source" run/.test(episodic[0].title),
      episodic[0]?.title,
    );
    // Nightly consolidation (3.3): the built-in agent, run by hand, writes its report note.
    const agentsNow = await invoke('agents:list');
    const cons = agentsNow.find((a) => a.action === 'consolidate');
    const consRun = await invoke('brain:consolidateNow');
    let consDone = null;
    for (let i = 0; i < 40 && !consDone; i++) {
      consDone = (await invoke('agents:runs', { agentId: cons?.id })).find((r) => r.id === consRun.runId && r.status !== 'running' && r.status !== 'queued');
      if (!consDone) await sleep(250);
    }
    const reports = await invoke('brain:search', { query: 'Brain consolidation' });
    check(
      'the Nightly consolidation agent is seeded (enabled, 03:30) and a run by hand writes its report note',
      cons?.enabled && cons.trigger.expr === '30 3 * * *' && consDone?.status === 'done' && reports.hits.some((x) => /^Brain consolidation /.test(x.title)),
      `${cons?.name} · ${consDone?.status}: ${consDone?.summary}`,
    );
    // Morning brief (3.4): the built-in agent on the mock model writes a dated note and one Inbox item.
    const brief = agentsNow.find((a) => a.action === 'brief');
    await invoke('agents:update', { id: brief.id, patch: { providerId: 'mockai', accountId: acct.id, modelId: 'mock-large' } });
    await invoke('agents:runNow', { id: brief.id });
    let briefRun = null;
    for (let i = 0; i < 60 && !briefRun; i++) {
      briefRun = (await invoke('agents:runs', { agentId: brief.id })).find((r) => r.status === 'done' || r.status === 'error');
      if (!briefRun) await sleep(250);
    }
    const briefItem = (await invoke('inbox:list')).find((x) => x.sourceKind === 'brain_brief');
    check(
      'the Morning brief (08:30 weekdays, enabled) writes a dated note and one Inbox item opening it',
      brief.enabled &&
        brief.trigger.expr === '30 8 * * 1-5' &&
        briefRun?.status === 'done' &&
        /^Morning brief \d{4}-\d{2}-\d{2}$/.test(briefItem?.title ?? '') &&
        briefItem?.target?.view === 'note',
      `${briefRun?.status} ${briefRun?.errorText ?? ''} · ${briefItem?.title}`,
    );
    await nav('Brain');
    await tab('Suggestions');
    await sleep(400);
    check('Brain › Suggestions has the profile suggestions list', (await page.getByTestId('profile-suggestions').count()) === 1);
    await tab('Digests');
    await sleep(400);
    check('Brain › Digests shows it', (await page.getByTestId('digest').count()) >= 1);
    await shot('brain-digests');
    // Settings › Brain switches (3.5) and the Metrics › Brain panel.
    await nav('Settings');
    await tab('Brain');
    await sleep(300);
    // A click, not uncheck(): the box changes when the saved settings come back, and uncheck() looks before that on a busy machine.
    await page.getByRole('checkbox', { name: 'Digests: agent' }).click();
    await sleep(300);
    const sb = await invoke('brain:setSettings', { consolidationCron: '45 2 * * *', consolidationBudgetUsd: 0.5 });
    const consAgent = (await invoke('agents:list')).find((a) => a.action === 'consolidate');
    check(
      'Settings › Brain turns digest kinds off and sets the consolidation schedule and budget (the agent follows)',
      sb.digests.agent === false &&
        sb.consolidationCron === '45 2 * * *' &&
        sb.consolidationBudgetUsd === 0.5 &&
        consAgent?.trigger.expr === '45 2 * * *' &&
        !(await invoke('brain:digests')).some((x) => x.kind === 'agent'),
      JSON.stringify({ digests: sb.digests, cron: consAgent?.trigger.expr }),
    );
    await invoke('brain:setSettings', { digests: { agent: true } });
    await nav('Metrics');
    await sleep(800);
    const bm = (await page.getByTestId('brain-metrics').textContent()) ?? '';
    check(
      'Metrics › Brain shows retrievals, cache hit, savings and consolidation',
      /Auto-context retrievals\s*\d+/.test(bm) && /Saved by caching/.test(bm) && /Consolidation/.test(bm),
      bm.slice(0, 160),
    );
    await shot('metrics-brain');
    // Trimming: a long chat moved to a small-window model.
    await invoke('models:create', {
      provider: 'mockai',
      id: 'mock-small',
      displayName: 'Mock Small',
      inPrice: 1,
      outPrice: 1,
      cacheReadPrice: null,
      cacheWritePrice: null,
      contextWindow: 4000,
    });
    const longConv = await invoke('conversations:create', {});
    await invoke('conversations:update', { id: longConv.id, patch: { autoContext: false } });
    for (let i = 0; i < 10; i++) {
      const s2 = await invoke('chat:send', {
        conversationId: longConv.id,
        text: `part ${i} ${'lorem ipsum '.repeat(150)}`,
        accountId: acct.id,
        providerId: 'mockai',
        modelId: 'mock-large',
      });
      await waitTurn(invoke, longConv.id, s2.assistantMessage.id);
    }
    const s3 = await invoke('chat:send', { conversationId: longConv.id, text: 'sum it up', accountId: acct.id, providerId: 'mockai', modelId: 'mock-small' });
    const m3 = await waitTurn(invoke, longConv.id, s3.assistantMessage.id);
    check(
      'a long chat moved to a small-window model succeeds with the omission notice',
      m3.status === 'complete' &&
        m3.meta.contextOmitted?.messages > 0 &&
        (m3.meta.notices ?? []).some((n) => /Earlier turns omitted to fit mock-small/.test(n)),
      (m3.meta.notices ?? []).join(' | '),
    );
  } catch (e) {
    check('brain completed', false, e.stack ?? String(e));
  } finally {
    await h.app.close();
  }
}
