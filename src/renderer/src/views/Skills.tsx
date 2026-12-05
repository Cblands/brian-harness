import { useCallback, useState } from 'react';
import { SKILL_TEMPLATE, type CustomSkill, type SkillFile, type SkillOption } from '@shared/skills';
import { api, formatRelative } from '../api';
import { useIpcQuery } from '../hooks/useIpcQuery';
import { useData } from '../stores/data';
import { HowTo } from '../components/HowTo';

/** Settings › Tools & skills › Skills: custom skills authored once and synced where they run, plus provider skills. */
export function SkillsPanel() {
  const { showError, notify } = useData('showError', 'notify');
  const { data: skills, reload: reloadSkills } = useIpcQuery('skills:list', { on: 'skills:changed', onError: showError });
  const {
    data: options,
    reload: reloadOptions,
    setData: setOptions,
  } = useIpcQuery('skills:options', { on: 'skills:changed', onError: showError, initial: [] });
  const [selected, setSelected] = useState<string | null>(null);
  const load = useCallback(() => {
    reloadSkills();
    reloadOptions();
  }, [reloadSkills, reloadOptions]);
  const current = skills?.find((s) => s.id === selected) ?? null;

  return (
    <div className="stack">
      <HowTo id="skills" title="How skills work">
        <p>
          A skill is a set of instructions (plus optional files) a model loads when a task matches its description, e.g. how to write release notes your way.
        </p>
        <ol>
          <li>
            <b>Turn skills on</b>: in <b>Settings › Autonomy</b>, raise <code>skills.use</code> above Observe. It&apos;s the one switch for all skills, on every
            account. On Claude Code accounts it also lets the model use its skill tool and read/write files, but only inside that chat&apos;s attachments
            folder.
          </li>
          <li>
            <b>Write one</b>: <b>+ New skill</b>. The <i>description</i> is what the model reads to decide when to use it, so say when (&quot;Use when writing
            release notes&quot;). The body holds the instructions; supporting files are optional. Or <b>Import from folder…</b> a folder with a{' '}
            <code>SKILL.md</code>.
          </li>
          <li>
            <b>Sync it to where it should run</b> (the <i>Sync to</i> list after saving): a Claude Code or Codex account gets a copy in its own skills folder;
            the Anthropic organization gets it through an API key. Accounts using your own terminal login share your <code>~/.claude</code> or{' '}
            <code>~/.codex</code>, so the copy lands there too. Edits re-sync automatically.
          </li>
          <li>
            <b>Use it</b>: pick it per chat with the <b>Skills</b> chip in the composer, or on an agent. If the account answering can&apos;t run a skill (not
            synced there, or the wrong kind of account), the turn runs without it and says so under the reply.
          </li>
        </ol>
        <p>
          <b>Provider skills</b> (below) are ready-made: Anthropic&apos;s document skills on API keys, Claude Code&apos;s built-in ones, and OpenAI&apos;s code
          interpreter and web search on OpenAI API keys. Files a skill makes appear as chips under the reply; click one to open it.
        </p>
      </HowTo>
      <div className="row" style={{ alignItems: 'flex-start', gap: 16 }}>
        <div className="stack" style={{ width: 220 }}>
          {(skills ?? []).map((s) => (
            <button key={s.id} onClick={() => setSelected(s.id)} style={s.id === selected ? { borderColor: 'var(--accent)' } : undefined} data-skill={s.name}>
              {s.name}
              {!s.enabled && (
                <span className="chip" style={{ marginLeft: 6 }}>
                  off
                </span>
              )}
            </button>
          ))}
          <button className="link" onClick={() => setSelected('new')}>
            + New skill
          </button>
          <button
            className="link"
            onClick={() =>
              void api
                .invoke('skills:import')
                .then((s) => {
                  if (!s) return;
                  notify(`Imported ${s.name}`);
                  setSelected(s.id);
                  load();
                })
                .catch(showError)
            }
          >
            Import from folder…
          </button>
        </div>
        {(current || selected === 'new') && (
          <SkillEditor
            key={current?.id ?? 'new'}
            skill={current}
            onSaved={(s) => {
              setSelected(s.id);
              load();
            }}
            onDeleted={() => {
              setSelected(null);
              load();
            }}
          />
        )}
      </div>
      <ProviderSkills options={options} onRefreshed={setOptions} />
    </div>
  );
}

function SkillEditor({ skill, onSaved, onDeleted }: { skill: CustomSkill | null; onSaved(s: CustomSkill): void; onDeleted(): void }) {
  const { accounts, showError, notify } = useData('accounts', 'showError', 'notify');
  const [name, setName] = useState(skill?.name ?? '');
  const [description, setDescription] = useState(skill?.description ?? '');
  const [body, setBody] = useState(skill?.body ?? SKILL_TEMPLATE);
  const [files, setFiles] = useState<SkillFile[]>(skill?.files ?? []);
  const [busy, setBusy] = useState(false);
  const targets = [
    ...accounts
      .filter((a) => a.kind === 'api' && a.family === 'anthropic' && a.providerBuiltin)
      .map((a) => ({ id: `anthropic:${a.id}`, label: `Anthropic organization (via ${a.label})` })),
    ...accounts
      .filter((a) => a.kind === 'cli')
      .map((a) => ({
        id: `cli:${a.id}`,
        // Accounts on the CLI's own login share ~/.claude or ~/.codex with your terminal sessions.
        label: `${a.label} (${a.family === 'anthropic' ? 'Claude Code' : 'Codex'})${a.config.configDir === null ? ` · writes to your own ~/${a.family === 'anthropic' ? '.claude' : '.codex'}/skills` : ''}`,
      })),
  ];
  const synced = new Set(skill?.syncs.map((s) => s.target) ?? []);
  const work = (p: Promise<unknown>) => {
    setBusy(true);
    return p.catch(showError).finally(() => setBusy(false));
  };
  const save = () =>
    work(
      (skill
        ? api.invoke('skills:update', { id: skill.id, patch: { name, description, body, files } })
        : api.invoke('skills:create', { name, description, body, files })
      ).then((s) => {
        notify(skill ? 'Saved (synced targets get the new version)' : 'Created');
        onSaved(s);
      }),
    );
  return (
    <div className="card stack" style={{ flex: 1, minWidth: 0 }} data-testid="skill-editor">
      <div className="row wrap small">
        <input aria-label="Skill name" placeholder="name (lowercase-with-hyphens)" value={name} onChange={(e) => setName(e.target.value)} />
        {skill && (
          <label className="row">
            <input
              type="checkbox"
              checked={skill.enabled}
              onChange={(e) => void work(api.invoke('skills:update', { id: skill.id, patch: { enabled: e.target.checked } }).then(onSaved))}
            />
            Offered in chats
          </label>
        )}
      </div>
      <textarea
        aria-label="Skill description"
        rows={2}
        placeholder="Description: when should the model use this skill?"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <label className="stack small">
        SKILL.md body (the frontmatter with name and description is added for you)
        <textarea aria-label="Skill body" rows={12} value={body} onChange={(e) => setBody(e.target.value)} />
      </label>
      <div className="stack small" style={{ gap: 4 }}>
        <span>Supporting files</span>
        {files.map((f, i) => (
          <div key={i} className="stack" style={{ gap: 2 }}>
            <div className="row">
              <input
                placeholder="path, e.g. reference/style.md"
                value={f.path}
                onChange={(e) => setFiles(files.map((x, j) => (j === i ? { ...x, path: e.target.value } : x)))}
              />
              <button className="link" onClick={() => setFiles(files.filter((_, j) => j !== i))}>
                remove
              </button>
            </div>
            <textarea rows={3} value={f.content} onChange={(e) => setFiles(files.map((x, j) => (j === i ? { ...x, content: e.target.value } : x)))} />
          </div>
        ))}
        <button className="link" onClick={() => setFiles([...files, { path: '', content: '' }])}>
          + file
        </button>
      </div>
      <div className="row">
        <button className="primary" disabled={busy || !name.trim() || !description.trim()} onClick={() => void save()}>
          {skill ? 'Save' : 'Create'}
        </button>
        {skill && (
          <>
            <button disabled={busy} onClick={() => void work(api.invoke('skills:export', { id: skill.id }).then((p) => p && notify(`Exported to ${p}`)))}>
              Export to folder…
            </button>
            <span className="spacer" />
            <button
              className="danger"
              disabled={busy}
              onClick={() =>
                confirm(`Delete ${skill.name}? Synced copies are removed too.`) && void work(api.invoke('skills:delete', { id: skill.id }).then(onDeleted))
              }
            >
              Delete
            </button>
          </>
        )}
      </div>
      {skill && (
        <div className="stack small" data-testid="skill-targets">
          <strong>Sync to</strong>
          {targets.length === 0 && <span className="muted">Add an Anthropic API-key account or a subscription account first.</span>}
          {targets.map((t) => {
            const sync = skill.syncs.find((s) => s.target === t.id);
            return (
              <label key={t.id} className="row" data-target={t.id}>
                <input
                  type="checkbox"
                  disabled={busy}
                  checked={synced.has(t.id)}
                  onChange={(e) =>
                    void work(
                      api
                        .invoke('skills:setTargets', { id: skill.id, targets: e.target.checked ? [...synced, t.id] : [...synced].filter((x) => x !== t.id) })
                        .then(onSaved),
                    )
                  }
                />
                {t.label}
                {sync && (
                  <span className={`chip ${sync.status === 'ok' ? 'ok' : 'danger'}`} title={sync.error ?? sync.remoteId ?? ''}>
                    {sync.status === 'ok' ? `synced ${sync.syncedAt ? formatRelative(sync.syncedAt) : ''}` : `error: ${sync.error ?? ''}`}
                  </span>
                )}
              </label>
            );
          })}
        </div>
      )}
    </div>
  );
}

function ProviderSkills({ options, onRefreshed }: { options: SkillOption[]; onRefreshed(o: SkillOption[]): void }) {
  const { accounts, showError, notify } = useData('accounts', 'showError', 'notify');
  const apiAccounts = accounts.filter((a) => a.kind === 'api' && a.family === 'anthropic' && a.providerBuiltin);
  const [acct, setAcct] = useState(apiAccounts[0]?.id ?? '');
  const groups: [string, SkillOption[]][] = [
    ['Anthropic API (managed skills)', options.filter((o) => o.id.startsWith('builtin:anthropic-api:'))],
    ['Claude Code (bundled; may be out of date)', options.filter((o) => o.id.startsWith('builtin:claude-cli:'))],
    ['OpenAI API (built-in tools)', options.filter((o) => o.kind === 'provider_tool')],
  ];
  return (
    <div className="card stack">
      <div className="row wrap">
        <strong>Provider skills</strong>
        <span className="spacer" />
        {apiAccounts.length > 0 && (
          <>
            <select aria-label="API account for listing" value={acct} onChange={(e) => setAcct(e.target.value)}>
              {apiAccounts.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.label}
                </option>
              ))}
            </select>
            <button
              onClick={() =>
                void api
                  .invoke('skills:refreshProvider', { accountId: acct })
                  .then((o) => {
                    onRefreshed(o);
                    notify('Anthropic skills refreshed');
                  })
                  .catch(showError)
              }
            >
              Refresh from Anthropic
            </button>
          </>
        )}
      </div>
      {groups.map(([label, list]) => (
        <div key={label} className="small">
          <span className="muted">{label}: </span>
          {list.map((o) => o.label).join(', ') || 'none'}
        </div>
      ))}
      <span className="muted small">
        Codex loads the skills in each account&apos;s CODEX_HOME/skills folder on its own; sync a custom skill to a Codex account to add it there.
      </span>
    </div>
  );
}
