import { check } from '../lib/check.mjs';
import { errText } from '../lib/ipc.mjs';
import { ME } from '../lib/oncall-world.mjs';
import { sleep, waitFor } from '../lib/wait.mjs';

/**
 * An alert closed in the provider leaves the open list; the same alert coming back rejoins its
 * incident and can be re-investigated, citing the earlier report. Then the Metrics tiles for
 * everything investigated so far.
 */
export async function reopenedIncident({ invoke, og, a1 }) {
  og.closeAlert(a1.id);
  await invoke('oncall:pollNow');
  check('closed in OpsGenie → it leaves my open alerts', (await invoke('alerts:list')).find((a) => a.id === a1.id)?.status === 'closed');
  const a3 = og.addAlert({ message: 'DB timeouts on orders-api', alias: 'db-timeouts-orders', priority: 'P2', owner: ME });
  await invoke('oncall:pollNow');
  await sleep(1500);
  const rows3 = await invoke('alerts:list');
  const r1 = rows3.find((a) => a.id === a1.id);
  const r3 = rows3.find((a) => a.id === a3.id);
  check(
    'the same alert coming back after the first closed rejoins its incident (reopened) and is covered by its investigation (its drawer lists it, on the first alert)',
    r3.incident?.id === r1.incident?.id &&
      r3.incident.status === 'open' &&
      !!r3.investigation &&
      (await invoke('alerts:get', { id: a3.id })).investigations.every((i) => i.alertId !== a3.id && i.via),
    `${r3.incident?.id === r1.incident?.id ? 'same incident' : 'new incident'}, ${r3.incident?.status}`,
  );
  // By hand it can still be investigated on its own; that report gets "Previously".
  await invoke('alerts:investigate', { id: a3.id });
  const inv3 = await waitFor(
    'the third investigation',
    async () => {
      const i = (await invoke('alerts:get', { id: a3.id })).investigations.find((x) => x.alertId === a3.id);
      return i && i.status !== 'running' ? i : null;
    },
    60_000,
  );
  const note3 = await invoke('notes:get', { id: inv3.noteId });
  const firstNotes = (await invoke('alerts:get', { id: a1.id })).investigations.map((i) => i.noteId).filter(Boolean);
  check(
    're-investigating it: the report cites the earlier investigation under Previously',
    firstNotes.some((id) => note3.body.includes(`brain note ${id}`)),
    (/- Previously:.*$/m.exec(note3.body) ?? ['(none)'])[0],
  );

  // ---- Metrics ----
  const m = await invoke('metrics:summary', { from: null, to: Date.now() + 1000 });
  const tile = (k) => m.tiles.find((t) => t.key === k);
  check(
    'Metrics: alerts investigated, median time to finding, verdict mix',
    tile('alerts_investigated').value === 5 && tile('time_to_finding').display !== '—' && /5 known/.test(tile('verdict_mix').display),
    `${tile('alerts_investigated').value} · ${tile('time_to_finding').display} · ${tile('verdict_mix').display}`,
  );
}

/**
 * Twelve lookalike alerts are one incident, investigated once, with a short note left on the
 * alert; Propose a fix without repos; and the storm limit, past which new incidents are not
 * investigated automatically.
 */
export async function burstAndStorm({ page, invoke, shot, nav, tab, harnessTest: test, og }) {
  await nav('Settings');
  await tab('On-call');
  await page.getByLabel('Note the finding on the alert').check();
  await sleep(500);
  await nav('On-call');
  // ---- Unique incidents: 12 lookalike alerts are one incident, investigated once (and all auto-acked) ----
  const burst = Array.from({ length: 12 }, (_, i) =>
    og.addAlert({ message: `Inode usage ${85 + i}% on worker-${i + 1}`, source: 'node-exporter', priority: 'P3', owner: ME }),
  );
  await invoke('oncall:pollNow');
  const burstRows = await waitFor('the burst in On-call', async () => {
    const rows = (await invoke('alerts:list')).filter((a) => burst.some((b) => b.id === a.id));
    return rows.length === 12 ? rows : null;
  });
  const incIds = [...new Set(burstRows.map((r) => r.incident?.id))];
  const burstInv = await waitFor(
    'the incident investigation',
    async () => {
      const r = (await invoke('alerts:list')).find((a) => a.id === burst[0].id);
      return r?.investigation && r.investigation.status !== 'running' ? r.investigation : null;
    },
    60_000,
  );
  await sleep(1500);
  const perAlert = await Promise.all(
    burst.map((b) => invoke('alerts:get', { id: b.id }).then((d) => d.investigations.filter((i) => i.alertId === b.id).length)),
  );
  check(
    'burst: 12 lookalike alerts → one incident (×12), one investigation; the rest are covered by it',
    incIds.length === 1 &&
      burstRows[0].incident.alertCount === 12 &&
      burstInv.status === 'done' &&
      perAlert.filter((n) => n > 0).length === 1 &&
      burstRows.every((r) => !r.investigation || r.investigation.id === burstInv.id),
    `${incIds.length} incident(s), ${perAlert.reduce((a, b) => a + b, 0)} investigation(s)`,
  );
  const noted = await waitFor('the note on the investigated alert', async () => burst.map((b) => og.get(b.id)).find((x) => x.notes.length), 15_000).catch(
    () => null,
  );
  const noteText = noted?.notes[0]?.note ?? '';
  check(
    'after the investigation, a one- or two-sentence plain note is on the alert (as me, nothing about Brian)',
    !!noteText && (noteText.match(/[.!?](\s|$)/g) ?? []).length <= 2 && !/brian|\*\*|https?:/i.test(noteText) && noted.notes[0].owner === ME,
    noteText,
  );
  const allAcked = await waitFor('all 12 auto-acked', async () => (burst.every((b) => og.get(b.id).acknowledged) ? true : null), 20_000).catch(() => false);
  check(
    'burst: every alert is auto-acknowledged (each would escalate on its own)',
    allAcked === true,
    `${burst.filter((b) => og.get(b.id).acknowledged).length}/12`,
  );
  await nav('Inbox');
  await nav('On-call');
  await sleep(500);
  check('On-call shows the burst as one row with ×12', (await page.getByText('×12').count()) === 1);
  await shot('oncall-incident');

  const noRepos = await invoke('alerts:planFix', { id: burst[0].id }).then(() => 'planned', errText);
  check('fixes: without repos in Settings › Repos, Propose a fix says where to add them', /No repos to fix in.*Settings › Repos/.test(noRepos), noRepos);

  // ---- Alert storm: past the limit, new incidents aren't investigated automatically (one banner) ----
  const s0 = await invoke('oncall:getSettings');
  await invoke('oncall:setSettings', { investigate: { ...s0.investigate, stormLimit: 1 } });
  const bannersStorm = await test('bannersShown');
  const storm = ['Kafka consumer lag on ledger', 'Redis evictions on sessions', 'ELB 5xx on edge'].map((m) =>
    og.addAlert({ message: m, priority: 'P2', owner: ME }),
  );
  await invoke('oncall:pollNow');
  await sleep(2000);
  const stormRows = (await invoke('alerts:list')).filter((a) => storm.some((x) => x.id === a.id));
  check(
    'storm: past the limit the new incidents are marked skipped, nothing is investigated, one banner',
    stormRows.length === 3 &&
      stormRows.every((r) => /^Alert storm/.test(r.incident?.skippedReason ?? '') && !r.investigation) &&
      (await test('bannersShown')) >= bannersStorm + 1,
    stormRows.map((r) => r.incident?.skippedReason?.slice(0, 40)).join(' | '),
  );
}
