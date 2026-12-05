import { useState } from 'react';
import type { McpEnvVar, McpServerInfo, McpToolEntry, McpTransport } from '@shared/mcp';
import { mcpTaskKind, mcpToolName } from '@shared/mcp';
import { api } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { levelOf, useData } from '../stores/data';
import type { AutonomyLevel } from '@shared/autonomy';
import { HowTo } from '../components/HowTo';

const STATUS_LABEL: Record<McpServerInfo['status'], string> = {
  connected: 'connected',
  connecting: 'connecting…',
  disconnected: 'not connected',
  needs_login: 'needs login',
  error: 'error',
};

/** Settings › Tools & skills › MCP servers: external servers (stdio or remote HTTP with OAuth) and their tools. */
/** What a write tool's autonomy level means for its calls, in a few words. */
export function levelNote(l: AutonomyLevel): string {
  return l === 'observe'
    ? 'Observe: won’t run'
    : l === 'propose'
      ? 'Propose: drafts only'
      : l === 'act_with_approval'
        ? 'runs after approval'
        : 'runs, then reports';
}

/** Why some of a server's tools are off: never turned on, or switched off because the server changed them. */
function reviewNote(tools: McpToolEntry[]): string {
  const count = (n: number) => `${n} ${n === 1 ? 'tool' : 'tools'}`;
  const fresh = tools.filter((t) => t.review === 'new').length;
  const changed = tools.filter((t) => t.review === 'changed').length;
  return [
    fresh ? `${count(fresh)} not turned on yet.` : '',
    changed ? `${count(changed)} switched off because the server changed ${changed === 1 ? 'its' : 'their'} description or inputs.` : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function McpServersPanel() {
  const { showError, notify, navigate, taskTypes } = useData('showError', 'notify', 'navigate', 'taskTypes');
  const { data: servers, reload: load } = useIpcQuery('mcp:list', { on: 'mcp:changed', onError: showError });
  const [busy, setBusy] = useState<string | null>(null);

  const run = (id: string, p: Promise<unknown>, done?: string) => {
    setBusy(id);
    p.then(() => done && notify(done))
      .catch(showError)
      .finally(() => {
        setBusy(null);
        load();
      });
  };
  const needLogin = (servers ?? []).filter((s) => s.status === 'needs_login');

  return (
    <div className="stack">
      <HowTo id="mcp" title="How to add an MCP server">
        <p>
          An MCP server gives models extra tools (Jira, Confluence, your own scripts…). Once a server is added here, its tools can be picked in any chat (the{' '}
          <b>Tools</b> chip) or agent, on every account: subscription accounts reach them through Brian, so Brian keeps every credential.
        </p>
        <h4>A. A server that runs on this Mac (local command)</h4>
        <ol>
          <li>
            Below, under <b>Add server</b>: give it a short name (e.g. <code>eng</code>) and choose <b>Local command (stdio)</b>.
          </li>
          <li>
            <b>Command</b>: the program that starts it, usually <code>node</code> (or <code>npx</code>, <code>uvx</code>). <b>Arguments</b>, one per line: the
            full path to the server&apos;s entry file, starting with <code>/</code> (e.g. <code>/…/my-server/dist/index.js</code>; <code>~</code> isn&apos;t
            expanded).
          </li>
          <li>
            <b>+ environment variable</b> for each credential the server needs, with <b>secret</b> ticked for tokens and passwords (encrypted with your
            Keychain, never shown again). Brian doesn&apos;t start servers in their own folder, so a server that normally reads a <code>.env</code> file
            won&apos;t find it: copy the values it needs here instead, and only the ones for tools you&apos;ll use.
          </li>
          <li>
            <b>Add</b>. It connects and lists its tools, all switched off. If it shows <i>error</i>, the message under it says why (often a wrong path or a
            missing value).
          </li>
        </ol>
        <h4>B. A remote server with sign-in (e.g. Atlassian)</h4>
        <ol>
          <li>
            <b>Add server</b> → <b>Remote (HTTP, OAuth)</b>, and paste its URL (Atlassian: <code>https://mcp.atlassian.com/v1/mcp</code>).
          </li>
          <li>
            <b>Log in</b> on its card. Your browser opens the service&apos;s sign-in page; approve, and Brian shows it <i>connected</i> with its tools, all
            switched off.
          </li>
          <li>If the sign-in later expires or is revoked, a banner here and an Inbox item ask you to log in again; its tools pause until you do.</li>
        </ol>
        <h4>C. Paste a JSON block</h4>
        <p>
          Under <b>Import from JSON</b>, paste a <code>{'{"mcpServers": {…}}'}</code> block (from a <code>.mcp.json</code> file or a server&apos;s README).
          Values whose names look like credentials are stored as secrets.
        </p>
        <h4>Then, for every server: turn on the tools you want</h4>
        <p>
          A server&apos;s tools start switched off, and each one starts ticked as a <b>write</b>. Read a tool&apos;s description, then tick <b>On</b> for the
          ones you want. A write never runs directly: it becomes a proposal that follows <b>Settings › Autonomy</b> (Observe until you raise it). Untick{' '}
          <b>write</b> only on a tool that just reads; it then runs whenever a chat or agent calls it. The description is what the model is told about the tool,
          so if a server later changes a tool&apos;s description or inputs, Brian switches that tool off again and asks you to look.
        </p>
      </HowTo>
      {needLogin.length > 0 && (
        <div className="card row wrap" data-testid="mcp-reauth" style={{ borderColor: 'var(--warn)' }}>
          <strong>Sign-in needed:</strong>
          <span className="small">
            {needLogin.map((s) => s.name).join(', ')}: its sign-in expired or was revoked; those tools are unavailable until you log in.
          </span>
          <span className="spacer" />
          {needLogin.map((s) => (
            <button
              key={s.id}
              className="primary"
              disabled={busy === s.id}
              onClick={() => run(s.id, api.invoke('mcp:login', { id: s.id }), `Signed in to ${s.name}`)}
            >
              Log in to {s.name}
            </button>
          ))}
        </div>
      )}
      {(servers ?? []).map((s) => (
        <div key={s.id} className="card stack" data-server={s.name}>
          <div className="row wrap">
            <strong>{s.name}</strong>
            <span className="chip">{s.transport}</span>
            <span
              className={`chip ${s.status === 'connected' ? 'ok' : s.status === 'error' || s.status === 'needs_login' ? 'danger' : ''}`}
              data-status={s.status}
            >
              {STATUS_LABEL[s.status]}
            </span>
            <span className="muted small" style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
              {s.transport === 'http' ? s.url : [s.command, ...s.args].join(' ')}
            </span>
            <span className="spacer" />
            <label className="row small">
              <input
                type="checkbox"
                checked={s.enabled}
                onChange={(e) => run(s.id, api.invoke('mcp:update', { id: s.id, patch: { enabled: e.target.checked } }))}
              />
              Enabled
            </label>
            {s.status === 'connected' ? (
              <button disabled={busy === s.id} onClick={() => run(s.id, api.invoke('mcp:disconnect', { id: s.id }))}>
                Disconnect
              </button>
            ) : (
              <button disabled={busy === s.id || !s.enabled} onClick={() => run(s.id, api.invoke('mcp:connect', { id: s.id }))}>
                {busy === s.id ? 'Working…' : 'Connect'}
              </button>
            )}
            {s.transport === 'http' && (
              <button disabled={busy === s.id} onClick={() => run(s.id, api.invoke('mcp:login', { id: s.id }), `Signed in to ${s.name}`)}>
                {s.auth?.loggedIn ? 'Log in again' : 'Log in'}
              </button>
            )}
            {s.auth?.loggedIn && (
              <button className="link" onClick={() => run(s.id, api.invoke('mcp:logout', { id: s.id }), `Signed out of ${s.name}`)}>
                Log out
              </button>
            )}
            <button
              className="danger"
              onClick={() => confirm(`Remove ${s.name}? Its tokens and secret values are deleted.`) && run(s.id, api.invoke('mcp:delete', { id: s.id }))}
            >
              Remove
            </button>
          </div>
          {s.lastError && <div className="error-text">{s.lastError}</div>}
          {s.auth && (
            <span className="muted small">
              OAuth: {s.auth.loggedIn ? 'signed in' : 'not signed in'}
              {s.auth.issuer ? ` · issuer ${s.auth.issuer}` : ''}
              {s.auth.clientId ? ` · client ${s.auth.clientId}` : ''}
            </span>
          )}
          {s.env.length > 0 && (
            <span className="muted small">Environment: {s.env.map((e) => (e.secret ? `${e.key}=••••` : `${e.key}=${e.value}`)).join(' · ')}</span>
          )}
          {s.tools.some((t) => t.review) && (
            <span className="small" data-testid="mcp-review">
              {reviewNote(s.tools)} Read the description, then tick <b>On</b>. Leave <b>write</b> ticked unless the tool only reads.
            </span>
          )}
          {s.tools.length > 0 && (
            <table className="tools">
              <thead>
                <tr>
                  <th>Tool</th>
                  <th>Description</th>
                  <th style={{ width: 70 }}>On</th>
                  <th style={{ width: 140 }}>Write</th>
                </tr>
              </thead>
              <tbody>
                {s.tools.map((t) => (
                  <tr key={t.name} data-tool={t.name}>
                    <td>
                      <code>{mcpToolName(s.name, t.name)}</code>
                      {t.review && (
                        <span className="chip warn" style={{ marginLeft: 6 }} data-review={t.review}>
                          {t.review}
                        </span>
                      )}
                    </td>
                    <td className="small">
                      {t.description}
                      {/* The argument names and their descriptions are text the model reads too, and a server can change only those. */}
                      <details open={!!t.review || undefined} data-testid="mcp-tool-arguments">
                        <summary>What a model is told about its arguments</summary>
                        <pre>{JSON.stringify(t.inputSchema, null, 2)}</pre>
                      </details>
                    </td>
                    <td>
                      <input
                        type="checkbox"
                        aria-label={`Enable ${t.name}`}
                        checked={t.enabled}
                        onChange={(e) => run(s.id, api.invoke('mcp:setTool', { id: s.id, tool: t.name, enabled: e.target.checked }))}
                      />
                    </td>
                    <td className="small">
                      <label className="row">
                        <input
                          type="checkbox"
                          aria-label={`${t.name} is a write`}
                          checked={t.write}
                          onChange={(e) => run(s.id, api.invoke('mcp:setTool', { id: s.id, tool: t.name, write: e.target.checked }))}
                        />
                        write
                      </label>
                      {t.write && (
                        <button
                          className="link"
                          onClick={() => navigate({ view: 'settings', tab: 'autonomy' })}
                          title={`${mcpTaskKind(s.name, t.name)} in Settings › Autonomy`}
                        >
                          {levelNote(levelOf(taskTypes, mcpTaskKind(s.name, t.name)))}
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      ))}
      {servers?.length === 0 && <div className="muted small">No MCP servers yet.</div>}
      <AddServer onAdded={load} />
      <ImportServers onAdded={load} />
    </div>
  );
}

function AddServer({ onAdded }: { onAdded(): void }) {
  const { showError, notify } = useData('showError', 'notify');
  const [name, setName] = useState('');
  const [transport, setTransport] = useState<McpTransport>('stdio');
  const [command, setCommand] = useState('');
  const [args, setArgs] = useState('');
  const [url, setUrl] = useState('');
  const [env, setEnv] = useState<McpEnvVar[]>([]);
  const add = () =>
    api
      .invoke('mcp:create', {
        name: name.trim(),
        transport,
        command: transport === 'stdio' ? command.trim() : null,
        args:
          transport === 'stdio'
            ? args
                .split('\n')
                .map((a) => a.trim())
                .filter(Boolean)
            : [],
        url: transport === 'http' ? url.trim() : null,
        env: env.filter((e) => e.key.trim()),
      })
      .then((s) => {
        notify(`Added ${s.name}; connecting`);
        setName('');
        setCommand('');
        setArgs('');
        setUrl('');
        setEnv([]);
        onAdded();
      })
      .catch(showError);
  return (
    <div className="card stack" data-testid="mcp-add">
      <strong>Add server</strong>
      <div className="row wrap small">
        <input aria-label="Server name" placeholder="name (e.g. eng)" value={name} onChange={(e) => setName(e.target.value)} />
        <select aria-label="Transport" value={transport} onChange={(e) => setTransport(e.target.value as McpTransport)}>
          <option value="stdio">Local command (stdio)</option>
          <option value="http">Remote (HTTP, OAuth)</option>
        </select>
      </div>
      {transport === 'stdio' ? (
        <>
          <input aria-label="Command" placeholder="command (e.g. node or npx)" value={command} onChange={(e) => setCommand(e.target.value)} />
          <textarea aria-label="Arguments" rows={2} placeholder="arguments, one per line" value={args} onChange={(e) => setArgs(e.target.value)} />
          {env.map((e, i) => (
            <div key={i} className="row small">
              <input placeholder="NAME" value={e.key} onChange={(x) => setEnv(env.map((y, j) => (j === i ? { ...y, key: x.target.value } : y)))} />
              <input
                placeholder="value"
                type={e.secret ? 'password' : 'text'}
                value={e.value}
                onChange={(x) => setEnv(env.map((y, j) => (j === i ? { ...y, value: x.target.value } : y)))}
              />
              <label className="row">
                <input type="checkbox" checked={e.secret} onChange={(x) => setEnv(env.map((y, j) => (j === i ? { ...y, secret: x.target.checked } : y)))} />
                secret
              </label>
              <button className="link" onClick={() => setEnv(env.filter((_, j) => j !== i))}>
                remove
              </button>
            </div>
          ))}
          <button className="link" onClick={() => setEnv([...env, { key: '', value: '', secret: true }])}>
            + environment variable
          </button>
        </>
      ) : (
        <input aria-label="Server URL" placeholder="https://…/mcp" value={url} onChange={(e) => setUrl(e.target.value)} />
      )}
      <div className="row">
        <button className="primary" disabled={!name.trim() || (transport === 'stdio' ? !command.trim() : !url.trim())} onClick={add}>
          Add
        </button>
        <span className="muted small">Secret values are encrypted with the macOS Keychain and never shown again.</span>
      </div>
    </div>
  );
}

function ImportServers({ onAdded }: { onAdded(): void }) {
  const { showError, notify } = useData('showError', 'notify');
  const [json, setJson] = useState('');
  return (
    <div className="card stack">
      <strong>Import from JSON</strong>
      <span className="muted small">
        Paste a Claude Code style <code>{'{"mcpServers": {…}}'}</code> blob (e.g. from <code>.mcp.json</code>). Environment values whose names look like
        credentials are stored as secrets.
      </span>
      <textarea
        aria-label="MCP servers JSON"
        rows={5}
        value={json}
        onChange={(e) => setJson(e.target.value)}
        placeholder='{"mcpServers": {"eng": {"command": "node", "args": ["dist/index.js"]}}}'
      />
      <div className="row">
        <button
          disabled={!json.trim()}
          onClick={() =>
            api
              .invoke('mcp:import', { json })
              .then((added) => {
                notify(`Imported ${added.map((s) => s.name).join(', ')}`);
                setJson('');
                onAdded();
              })
              .catch(showError)
          }
        >
          Import
        </button>
      </div>
    </div>
  );
}
