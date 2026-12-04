import { check } from '../lib/check.mjs';
import { ME } from '../lib/oncall-world.mjs';
import { sleep, waitFor } from '../lib/wait.mjs';

/** The other two connections, served by the same fake: Jira Service Management Operations and Rootly. */
export async function oncallProviders({ page, invoke, shot, nav, tab, og }) {
  // ---- The Atlassian connection (JSM Operations: my email + API token, no integration) ----
  {
    await invoke('oncall:setSettings', { connection: 'atlassian', atlassianSite: 'https://acme.atlassian.net/jira/ops/alerts' });
    const notYet = await invoke('oncall:status');
    await invoke('oncall:setSecret', { name: 'atlassian_token', value: 'atl-token' });
    const set = await invoke('oncall:getSettings');
    await nav('Settings');
    await tab('On-call');
    await sleep(400);
    const shown =
      (await page.getByLabel('Connection').inputValue()) === 'atlassian' &&
      (await page.getByLabel('API token').count()) === 1 &&
      (await page.getByLabel('API key (read)').count()) === 0;
    await shot('settings-oncall-atlassian');
    check(
      'Settings › On-call: Connect with my Atlassian account (site from a pasted URL, my email, a token); the OpsGenie key fields hide',
      set.connection === 'atlassian' && set.atlassianSite === 'acme.atlassian.net' && set.connected && shown && notYet.opsgenie.health !== 'ok',
      `${set.connection} ${set.atlassianSite} connected=${set.connected} shown=${shown}`,
    );
    const before = og.state.calls.length;
    const jsmAlert = og.addAlert({ message: 'Search latency p99 above 2 s', alias: 'search-p99', priority: 'P2', owner: ME });
    await invoke('oncall:pollNow');
    const acked = await waitFor('the auto-ack through JSM Operations', async () => (og.get(jsmAlert.id).acknowledged ? og.get(jsmAlert.id) : null), 15_000);
    const listed = await waitFor('the acknowledged row', async () => (await invoke('alerts:list')).find((a) => a.id === jsmAlert.id && a.acknowledged), 10_000);
    const calls = og.state.calls.slice(before);
    const st = await invoke('oncall:status');
    check(
      'through JSM Operations as me: alerts polled, on call from my schedule (by account id), auto-acked as me; no GenieKey call',
      st.opsgenie.health === 'ok' &&
        st.onCall.onCall &&
        st.onCall.source === 'schedule' &&
        acked.report.acknowledgedBy === ME &&
        calls.some((c) => c.path === `/jsm/ops/api/fake-cloud-id/v1/alerts/${jsmAlert.id}/acknowledge`) &&
        calls.every((c) => !c.key || c.key === `basic:${ME}`) &&
        !!listed,
      `${st.opsgenie.health} ${st.onCall.source}:${st.onCall.onCall} by=${acked.report.acknowledgedBy} ${calls.map((c) => `${c.method} ${c.path.replace('/jsm/ops/api/fake-cloud-id/v1', '')} ${c.key ?? '-'}`).join(' | ')}`,
    );
    await invoke('oncall:setSettings', { connection: 'opsgenie' });
  }

  // ---- Rootly (personal API key; Brian filters; on call from my shifts) ----
  {
    await invoke('oncall:setSettings', { connection: 'rootly', teamQuery: 'status:open AND teams:"Platform"' });
    await invoke('oncall:setSecret', { name: 'rootly_token', value: 'rootly-token' });
    const set = await invoke('oncall:getSettings');
    await nav('Settings');
    await tab('On-call');
    await sleep(400);
    const shown =
      (await page.getByLabel('Connection').inputValue()) === 'rootly' &&
      (await page.getByLabel('Rootly API key').count()) === 1 &&
      (await page.getByLabel('API key (read)').count()) === 0;
    await shot('settings-oncall-rootly');
    check(
      'Settings › On-call: Connect with Rootly (just the API key); "mine" = what notified me',
      set.connection === 'rootly' && set.connected && set.query === 'status:open AND notified:<me>' && shown,
      `${set.connection} connected=${set.connected} query=${set.query} shown=${shown}`,
    );
    const before = og.state.calls.length;
    const rAlert = og.addAlert({ message: 'Signup form submissions failing', alias: 'signup-form', priority: 'P1', owner: ME, teams: ['Platform'] });
    const teamAlert = og.addAlert({
      message: 'Lead queue lag',
      alias: 'lead-queue',
      priority: 'P3',
      recipients: ['teammate@example.com'],
      teams: ['Platform'],
    });
    await invoke('oncall:pollNow');
    const acked = await waitFor('the auto-ack through Rootly', async () => (og.get(rAlert.id).acknowledged ? og.get(rAlert.id) : null), 15_000);
    const row = await waitFor(
      'the acknowledged Rootly row',
      async () => (await invoke('alerts:list')).find((a) => a.id === rAlert.id && a.acknowledged),
      10_000,
    );
    const calls = og.state.calls.slice(before);
    const st = await invoke('oncall:status');
    const teamRow = (await invoke('alerts:list')).find((a) => a.id === teamAlert.id);
    check(
      'through Rootly as me: my alert polled (Critical → P1), on call from my shift, auto-acked as me; the team alert listed under Team and not acked; only Rootly calls',
      st.opsgenie.health === 'ok' &&
        st.onCall.onCall &&
        st.onCall.source === 'schedule' &&
        acked.report.acknowledgedBy === ME &&
        row.priority === 'P1' &&
        calls.some((c) => c.path === `/v1/alerts/${rAlert.id}/acknowledge`) &&
        calls.every((c) => !c.key || c.key === `rootly:${ME}`) &&
        teamRow?.scope === 'team' &&
        !og.get(teamAlert.id).acknowledged,
      `${st.opsgenie.health} ${st.onCall.source}:${st.onCall.onCall} ${row?.priority} team=${teamRow?.scope} ${calls.length} calls`,
    );
    await invoke('oncall:setSettings', { connection: 'opsgenie', teamQuery: '' });
  }
  check('the app is still alive', Array.isArray(await invoke('alerts:list')));
}
