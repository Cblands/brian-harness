import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { AccountView, ContentBlock, ContextSource, Conversation, Message, ModelInfo, ProviderInfo, TurnAttempt } from '@shared/types';
import type { BrianToolInfo } from '@shared/tools';
import { runnerFor, type SkillOption } from '@shared/skills';
import { worstWindow } from '@shared/limits';
import { api, formatRelative, formatTime } from '../api';
import { Markdown } from '../components/Markdown';
import { DiscussionBar } from '../components/Discuss';
import { useShallow } from 'zustand/react/shallow';
import { useChat, type LiveTurn } from '../stores/chat';
import { levelOf, modelKey, parseModelKey, selectableModels, useData } from '../stores/data';
import { levelNote } from './McpServers';

export function ChatView({ conversationId, messageId }: { conversationId?: string; messageId?: string }) {
  const { conversations, navigate, showError, personas } = useData('conversations', 'navigate', 'showError', 'personas');
  const active = conversations.find((c) => c.id === conversationId) ?? null;

  useEffect(() => {
    if (!conversationId && conversations[0]) navigate({ view: 'chat', conversationId: conversations[0].id });
  }, [conversationId, conversations, navigate]);

  const newChat = async () => {
    try {
      const last = conversations[0];
      const c = await api.invoke('conversations:create', {
        personaId: last?.personaId ?? personas.find((p) => p.name === 'Default')?.id ?? null,
        accountId: last?.defaultAccountId ?? null,
        providerId: last?.defaultProviderId ?? null,
        modelId: last?.defaultModelId ?? null,
      });
      await useData.getState().loadConversations();
      navigate({ view: 'chat', conversationId: c.id });
    } catch (e) {
      showError(e);
    }
  };

  return (
    <div className="chat">
      <aside className="convs">
        <header>
          <button className="primary" onClick={newChat} style={{ flex: 1 }}>
            New chat
          </button>
        </header>
        <ul>
          {conversations.map((c) => (
            <li key={c.id} className={c.id === conversationId ? 'active' : ''} onClick={() => navigate({ view: 'chat', conversationId: c.id })} title={c.title}>
              {c.title}
              <div className="muted small">{formatTime(c.updatedAt)}</div>
            </li>
          ))}
        </ul>
      </aside>
      {active ? (
        <Thread key={active.id} conversation={active} highlightId={messageId} />
      ) : (
        <div className="empty">
          <p>No conversations yet.</p>
          <button className="primary" onClick={newChat}>
            Start a chat
          </button>
        </div>
      )}
    </div>
  );
}

function Thread({ conversation, highlightId }: { conversation: Conversation; highlightId?: string }) {
  const {
    accounts,
    models: allModels,
    providers,
    personas,
    showError,
    navigate,
  } = useData('accounts', 'models', 'providers', 'personas', 'showError', 'navigate');
  const models = useMemo(() => selectableModels(allModels, providers), [allModels, providers]);
  // Only whether a turn runs, and which: the text of a streaming reply is followed by MessageList alone.
  const liveTurnId = useChat((s) => Object.values(s.live).find((l) => l.conversationId === conversation.id)?.turnId);
  const [accountId, setAccountId] = useState<string | null>(conversation.defaultAccountId);
  // "provider::id" so the same model id under two providers stays distinct; '' = default.
  const [modelChoice, setModelChoice] = useState<string>(
    conversation.defaultModelId ? modelKey(conversation.defaultProviderId ?? '', conversation.defaultModelId) : '',
  );
  const choice = parseModelKey(modelChoice);
  const [text, setText] = useState('');
  const stick = useRef(true);

  useEffect(() => {
    useChat.getState().loadConversation(conversation.id).catch(showError);
  }, [conversation.id, showError]);

  const account = accounts.find((a) => a.id === accountId) ?? null;
  const send = async () => {
    const body = text.trim();
    if (!body || liveTurnId) return;
    setText('');
    stick.current = true;
    if (highlightId) navigate({ view: 'chat', conversationId: conversation.id });
    try {
      await useChat.getState().send({
        conversationId: conversation.id,
        text: body,
        accountId,
        providerId: choice?.providerId || null,
        modelId: choice?.modelId ?? null,
        tools: conversation.tools,
        skills: conversation.skills,
      });
    } catch (e) {
      setText(body);
      showError(e);
    }
  };

  const setPersona = (personaId: string) =>
    api.invoke('conversations:update', { id: conversation.id, patch: { personaId: personaId || null } }).catch(showError);

  const archive = () =>
    api
      .invoke('conversations:update', { id: conversation.id, patch: { archived: true } })
      .then(() => navigate({ view: 'chat' }))
      .catch(showError);

  const remove = () => {
    if (!confirm(`Delete "${conversation.title}"? This cannot be undone.`)) return;
    api
      .invoke('conversations:delete', { id: conversation.id })
      .then(() => navigate({ view: 'chat' }))
      .catch(showError);
  };

  return (
    <section className="thread">
      <div className="thread-head">
        <div className="title" title={conversation.title}>
          {conversation.title}
        </div>
        <label className="small muted">Persona</label>
        <select value={conversation.personaId ?? ''} onChange={(e) => void setPersona(e.target.value)}>
          <option value="">None</option>
          {personas.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button onClick={archive} title="Archive">
          Archive
        </button>
        <button className="danger" onClick={remove} title="Delete">
          Delete
        </button>
      </div>
      <DiscussionBar conversationId={conversation.id} turnRunning={!!liveTurnId} />
      <MessageList conversationId={conversation.id} accounts={accounts} highlightId={highlightId} stick={stick} />
      <div className="composer">
        <textarea
          value={text}
          placeholder="Message… (Enter to send, Shift+Enter for a newline)"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void send();
            }
          }}
          autoFocus
        />
        <div className="controls">
          <AccountPicker
            accounts={accounts}
            providers={providers}
            modelId={choice?.modelId ?? null}
            value={accountId}
            onChange={(id) => {
              setAccountId(id);
              const acct = accounts.find((a) => a.id === id);
              if (acct && choice && choice.providerId !== acct.provider) setModelChoice('');
            }}
          />
          <ModelPicker models={models} providers={providers} account={account} value={modelChoice} onChange={setModelChoice} />
          <ToolsChip conversation={conversation} />
          <SkillsChip conversation={conversation} account={account} />
          <button
            className={`chip${conversation.autoContext ? ' accent' : ''}`}
            data-testid="auto-context"
            aria-pressed={conversation.autoContext}
            title="Auto-context: add relevant notes from your brain to each message (Brain › Context used lists them)"
            onClick={() => void api.invoke('conversations:update', { id: conversation.id, patch: { autoContext: !conversation.autoContext } }).catch(showError)}
          >
            Brain {conversation.autoContext ? 'on' : 'off'}
          </button>
          <span className="spacer" />
          {liveTurnId ? (
            <button className="danger" onClick={() => void useChat.getState().abort(liveTurnId).catch(showError)}>
              Stop
            </button>
          ) : (
            <button className="primary" onClick={() => void send()} disabled={!text.trim()}>
              Send
            </button>
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * The messages of a thread. A streaming reply changes the store about 33 times a second; this is
 * the one component that follows it, and it hands the new text to the one message it belongs to.
 * `stick` says whether the list follows its end: the composer sets it when a message is sent.
 */
function MessageList({
  conversationId,
  accounts,
  highlightId,
  stick,
}: {
  conversationId: string;
  accounts: AccountView[];
  highlightId?: string;
  stick: RefObject<boolean>;
}) {
  const messages = useChat((s) => s.messages[conversationId]);
  const live = useChat(useShallow((s) => Object.values(s.live).filter((l) => l.conversationId === conversationId)));
  const liveTurn = live[0];
  const scroller = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (highlightId) {
      el.querySelector(`[data-id="${highlightId}"]`)?.scrollIntoView({ block: 'center' });
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, liveTurn?.text, highlightId, stick]);

  return (
    <div
      className="messages"
      ref={scroller}
      onScroll={(e) => {
        const el = e.currentTarget;
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
      }}
    >
      {(messages ?? []).map((m) => (
        <MessageView key={m.id} message={m} live={live.find((l) => l.messageId === m.id)} accounts={accounts} highlight={m.id === highlightId} />
      ))}
      {messages && messages.length === 0 && <div className="empty">Ask anything. Pick an account and model below, or leave both on Auto.</div>}
    </div>
  );
}

function accountSuffix(a: AccountView, modelId: string | null): string {
  const flags: string[] = [];
  const { used, window } = worstWindow(a.windows, modelId, Date.now());
  if (used !== null && window && used >= 0.8) flags.push(`${window.label ?? window.kind} ${Math.round(used * 100)}%`);
  if (!a.enabled) flags.push('disabled');
  if (a.cooldownUntil && a.cooldownUntil > Date.now()) flags.push(`cooldown ${formatRelative(a.cooldownUntil)}`);
  if (a.login.status === 'logged_out') flags.push('logged out');
  if (a.budgetUsd !== null && a.periodSpendUsd >= a.budgetUsd) flags.push('over budget');
  return flags.length ? ` — ${flags.join(', ')}` : '';
}

export function AccountPicker({
  accounts,
  providers,
  modelId,
  value,
  onChange,
}: {
  accounts: AccountView[];
  providers: ProviderInfo[];
  modelId: string | null;
  value: string | null;
  onChange(id: string | null): void;
}) {
  const groups = providers.map((p) => [p, accounts.filter((a) => a.provider === p.id)] as const).filter(([, list]) => list.length);
  return (
    <select value={value ?? ''} onChange={(e) => onChange(e.target.value || null)} title="Account for this turn (failover still applies)">
      <option value="">Auto account (subscriptions first)</option>
      {groups.map(([provider, list]) => (
        <optgroup key={provider.id} label={provider.label}>
          {list.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label} ({a.kind === 'cli' ? 'subscription' : 'API'}){accountSuffix(a, modelId)}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

export function ModelPicker({
  models,
  providers,
  account,
  value,
  onChange,
}: {
  models: ModelInfo[];
  providers: ProviderInfo[];
  account: AccountView | null;
  value: string;
  onChange(key: string): void;
}) {
  const visible = account ? models.filter((m) => m.provider === account.provider) : models;
  const groups = providers.map((p) => [p, visible.filter((m) => m.provider === p.id)] as const).filter(([, l]) => l.length);
  // A default that was deleted or disabled still shows, so the select isn't silently blank.
  const missing = value && !visible.some((m) => modelKey(m.provider, m.id) === value);
  return (
    <select value={value} onChange={(e) => onChange(e.target.value)} title="Model for this turn">
      <option value="">{account ? 'Default model' : 'Default model (Anthropic)'}</option>
      {missing && <option value={value}>{parseModelKey(value)?.modelId} (unavailable)</option>}
      {groups.map(([provider, list]) => (
        <optgroup key={provider.id} label={provider.label}>
          {list.map((m) => (
            <option key={m.id} value={modelKey(m.provider, m.id)}>
              {m.displayName}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}

/** Memoised: a message that is not streaming keeps its props, so a batch of text re-renders the streaming message only. */
const MessageView = memo(function MessageView({
  message,
  live,
  accounts,
  highlight,
}: {
  message: Message;
  live?: LiveTurn;
  accounts: AccountView[];
  highlight: boolean;
}) {
  const label = (id: string | null) => accounts.find((a) => a.id === id)?.label ?? 'deleted account';
  if (message.role === 'system') {
    // Context the model gets every turn (e.g. what a discussion is about).
    const text = message.content.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    return (
      <details className="msg system small muted" data-id={message.id}>
        <summary>Context given to the agent</summary>
        <Markdown text={text} />
      </details>
    );
  }
  if (message.role === 'user') {
    const text = message.content.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
    return (
      <div className={`msg user${highlight ? ' highlight' : ''}`} data-id={message.id}>
        <div className="bubble">
          <Markdown text={text} />
        </div>
      </div>
    );
  }
  const streaming = !!live || message.status === 'streaming' || message.status === 'pending';
  const text = live ? live.text : message.content.blocks.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
  const thinking = live ? live.thinking : message.content.blocks.map((b) => (b.type === 'thinking' ? b.text : '')).join('\n');
  const blocks = live ? live.blocks : message.content.blocks;
  const failed = (message.meta.attempts ?? []).filter((a) => a.outcome !== 'ok' && a.outcome !== 'aborted');
  const servingAccount = live?.accountId ?? message.accountId;
  return (
    <div className={`msg assistant${highlight ? ' highlight' : ''}`} data-id={message.id}>
      <div className="bubble">
        {live?.notices.map((n, i) => (
          <div key={i} className="notice">
            ↪ Failing over: {n}
          </div>
        ))}
        {thinking.trim() && (
          <details className="thinking">
            <summary>Thinking</summary>
            <pre>{thinking}</pre>
          </details>
        )}
        {blocks.some((b) => b.type === 'tool_use' || b.type === 'file') ? (
          <ToolTranscript blocks={blocks} streaming={streaming} />
        ) : text || !streaming ? (
          <Markdown text={text} streaming={streaming} />
        ) : (
          <span className="muted cursor">Waiting for {label(servingAccount)}</span>
        )}
        {(message.meta.notices ?? []).map((n, i) => (
          <div key={`n${i}`} className="notice">
            {n}
          </div>
        ))}
        {!!message.meta.contextUsed?.length && <ContextUsed sources={message.meta.contextUsed} />}
        {message.status === 'error' && <div className="error-text">{message.errorText}</div>}
      </div>
      <div className="provenance">
        {servingAccount && <span className="chip">{label(servingAccount)}</span>}
        <span className="chip">{message.meta.servedModel ?? message.modelId ?? 'default model'}</span>
        {failed.map((a: TurnAttempt, i) => (
          <span key={i} className="chip warn" title={a.detail}>
            skipped {label(a.accountId)}: {a.outcome.replace('_', ' ')}
          </span>
        ))}
        {message.status === 'aborted' && <span className="chip warn">stopped</span>}
        {message.meta.stopReason === 'refusal' && <span className="chip danger">refused</span>}
        {!!message.meta.skills?.length && (
          <span className="chip" title={message.meta.skills.join(', ')}>
            {message.meta.skills.length} skill{message.meta.skills.length === 1 ? '' : 's'}
          </span>
        )}
        {!!message.meta.tools?.length && (
          <span className="chip" title={message.meta.tools.join(', ')}>
            {message.meta.tools.length} tool{message.meta.tools.length === 1 ? '' : 's'}
          </span>
        )}
        {!streaming && <span>{formatTime(message.createdAt)}</span>}
      </div>
    </div>
  );
});

/** The brain notes auto-context added to this turn's prompt. */
function ContextUsed({ sources }: { sources: ContextSource[] }) {
  const { navigate } = useData('navigate');
  const tokens = sources.reduce((n, s) => n + s.tokens, 0);
  return (
    <details className="context-used" data-testid="context-used">
      <summary className="small muted">
        Context used: {sources.length} note{sources.length === 1 ? '' : 's'} (≈ {tokens.toLocaleString()} tokens)
      </summary>
      <ul className="small">
        {sources.map((s) => (
          <li key={s.id}>
            <button className="link" onClick={() => navigate({ view: 'note', id: s.id })}>
              {s.title}
            </button>{' '}
            <span className="muted">· {s.kind}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** A tool turn in order: text, then each call with its result as a collapsible block. */
function ToolTranscript({ blocks, streaming }: { blocks: ContentBlock[]; streaming: boolean }) {
  const results = new Map(blocks.filter((b): b is ToolResult => b.type === 'tool_result').map((b) => [b.toolUseId, b]));
  const lastText = blocks.reduce((n, b, i) => (b.type === 'text' ? i : n), -1);
  return (
    <>
      {blocks.map((b, i) => {
        if (b.type === 'text') return b.text.trim() ? <Markdown key={i} text={b.text} streaming={streaming && i === lastText} /> : null;
        if (b.type === 'file') return <FileChip key={i} file={b} />;
        if (b.type !== 'tool_use') return null;
        return <ToolCall key={i} call={b} result={results.get(b.id)} />;
      })}
    </>
  );
}

type ToolUse = Extract<ContentBlock, { type: 'tool_use' }>;
type ToolResult = Extract<ContentBlock, { type: 'tool_result' }>;

/** One tool call and its result. Memoised: the blocks of a streaming turn keep their identity, so text arriving after a call does not render it again. */
const ToolCall = memo(function ToolCall({ call, result: r }: { call: ToolUse; result?: ToolResult }) {
  const input = JSON.stringify(call.input ?? {});
  return (
    <details className={`tool-call${r?.isError ? ' error' : ''}`} data-tool={call.name}>
      <summary>
        <span className="tool-name">{call.name}</span> <span className="muted">{input.length > 120 ? `${input.slice(0, 120)}…` : input}</span>
        <span className="muted">{r ? (r.isError ? ' · failed' : ' · done') : ' · running…'}</span>
      </summary>
      <div className="small muted">Input</div>
      <pre>{JSON.stringify(call.input ?? {}, null, 2)}</pre>
      {r && (
        <>
          <div className="small muted">{r.isError ? 'Error' : 'Result'}</div>
          <pre>{r.output}</pre>
        </>
      )}
    </details>
  );
});

/** The composer's Tools chip: registry tools grouped by source, remembered per conversation. */
function ToolsChip({ conversation }: { conversation: Conversation }) {
  const { tools, showError, navigate, taskTypes } = useData('tools', 'showError', 'navigate', 'taskTypes');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const selected = new Set(conversation.tools);
  const available = conversation.tools.filter((n) => tools.some((t) => t.name === n));
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  const save = (next: string[]) =>
    api
      .invoke('conversations:update', { id: conversation.id, patch: { tools: next } })
      .then(() => useData.getState().loadConversations())
      .catch(showError);
  const groups = new Map<string, BrianToolInfo[]>();
  for (const t of tools) groups.set(t.source, [...(groups.get(t.source) ?? []), t]);
  return (
    <div className="menu-wrap" ref={ref}>
      <button className={`chip${available.length ? ' accent' : ''}`} onClick={() => setOpen(!open)} title="Tools the model may call in this conversation">
        Tools{available.length ? ` · ${available.length}` : ''}
      </button>
      {open && (
        <div className="card review-pop stack tools-pop" role="dialog" aria-label="Tools">
          <div className="row">
            <strong className="small">Tools for this conversation</strong>
            <span className="spacer" />
            <button className="link small" onClick={() => void save(tools.filter((t) => t.readOnly).map((t) => t.name))}>
              all read-only
            </button>
            <button className="link small" onClick={() => void save([])}>
              none
            </button>
          </div>
          {[...groups].map(([source, list]) => (
            <div key={source} className="stack" style={{ gap: 2 }}>
              <span className="muted small">{source === 'brian' ? 'Brian' : source.replace(/^mcp:/, 'MCP · ')}</span>
              {list.map((t) => (
                <label key={t.name} className="row small" title={t.description}>
                  <input
                    type="checkbox"
                    checked={selected.has(t.name)}
                    onChange={(e) => void save(e.target.checked ? [...conversation.tools, t.name] : conversation.tools.filter((n) => n !== t.name))}
                  />
                  <code>{t.name}</code>
                  {!t.readOnly && (
                    <span
                      className={`chip ${levelOf(taskTypes, t.taskKind ?? '') === 'observe' ? 'danger' : 'warn'}`}
                      title={`${t.taskKind} in Settings › Autonomy`}
                    >
                      write · {levelNote(levelOf(taskTypes, t.taskKind ?? ''))}
                    </span>
                  )}
                </label>
              ))}
            </div>
          ))}
          <span className="muted small">Writes follow Settings › Autonomy; at Observe they don&apos;t run.</span>
          <button className="link small" onClick={() => navigate({ view: 'settings', tab: 'mcp' })}>
            Add MCP servers…
          </button>
        </div>
      )}
    </div>
  );
}

function FileChip({ file }: { file: Extract<ContentBlock, { type: 'file' }> }) {
  const { showError, notify } = useData('showError', 'notify');
  const kb = file.size < 1024 ? `${file.size} B` : file.size < 1_048_576 ? `${Math.round(file.size / 1024)} KB` : `${(file.size / 1_048_576).toFixed(1)} MB`;
  return (
    <button
      className="chip file-chip"
      data-file={file.name}
      title={file.path}
      onClick={() =>
        void api
          .invoke('app:openFile', { path: file.path })
          .then((r) => r === 'revealed' && notify(`${file.name} is not a document, so Brian shows it in Finder and does not open it`))
          .catch(showError)
      }
    >
      📄 {file.name} · {kb}
    </button>
  );
}

/**
 * The composer's Skills chip: skills and provider tools for this conversation. Options the
 * picked account can't run are disabled with the reason; the chip is off while skills.use is
 * at Observe.
 */
function SkillsChip({ conversation, account }: { conversation: Conversation; account: AccountView | null }) {
  const { skillOptions, taskTypes, showError, navigate } = useData('skillOptions', 'taskTypes', 'showError', 'navigate');
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const level = taskTypes.find((t) => t.kind === 'skills.use')?.autonomy ?? 'observe';
  const runner = account ? runnerFor(account.family, account.kind, account.providerBuiltin) : null;
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open]);
  const why = (o: SkillOption): string | null => {
    if (!account) return null; // Auto: decided per serving account at send time
    if (!runner || !o.runners.includes(runner))
      return o.kind === 'custom' && runner && runner !== 'openai-api' ? `not synced to ${account.label}` : `${account.label} can't run it`;
    return null;
  };
  const save = (next: string[]) =>
    api
      .invoke('conversations:update', { id: conversation.id, patch: { skills: next } })
      .then(() => useData.getState().loadConversations())
      .catch(showError);
  if (level === 'observe') {
    return (
      <button
        className="chip"
        data-testid="skills-chip"
        title="Skills are off: skills.use is set to Observe. Click to change it in Settings › Autonomy."
        onClick={() => navigate({ view: 'settings', tab: 'autonomy' })}
      >
        Skills off
      </button>
    );
  }
  const n = conversation.skills.length;
  return (
    <div className="menu-wrap" ref={ref}>
      <button
        className={`chip${n ? ' accent' : ''}`}
        data-testid="skills-chip"
        onClick={() => setOpen(!open)}
        title="Skills and provider tools for this conversation"
      >
        Skills{n ? ` · ${n}` : ''}
      </button>
      {open && (
        <div className="card review-pop stack tools-pop" role="dialog" aria-label="Skills">
          <strong className="small">Skills for this conversation</strong>
          {(['custom', 'builtin', 'provider_tool'] as const).map((kind) => {
            const list = skillOptions.filter((o) => o.kind === kind);
            if (!list.length) return null;
            return (
              <div key={kind} className="stack" style={{ gap: 2 }}>
                <span className="muted small">{kind === 'custom' ? 'Your skills' : kind === 'builtin' ? 'Provider skills' : 'OpenAI built-in tools'}</span>
                {list.map((o) => {
                  const reason = why(o);
                  return (
                    <label key={o.id} className={`row small${reason ? ' muted' : ''}`} title={reason ?? o.description} data-skill={o.id}>
                      <input
                        type="checkbox"
                        disabled={!!reason && !conversation.skills.includes(o.id)}
                        checked={conversation.skills.includes(o.id)}
                        onChange={(e) => void save(e.target.checked ? [...conversation.skills, o.id] : conversation.skills.filter((x) => x !== o.id))}
                      />
                      {o.label}
                      {reason && <span className="muted">({reason})</span>}
                    </label>
                  );
                })}
              </div>
            );
          })}
          <button className="link small" onClick={() => navigate({ view: 'settings', tab: 'skills' })}>
            Manage skills…
          </button>
        </div>
      )}
    </div>
  );
}
