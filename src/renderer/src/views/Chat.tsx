import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { AccountView, Conversation, Message, ModelInfo, ProviderInfo, TurnAttempt } from '@shared/types';
import { worstWindow } from '@shared/limits';
import { api, formatRelative, formatTime } from '../api';
import { Markdown } from '../components/Markdown';
import { useShallow } from 'zustand/react/shallow';
import { useChat, type LiveTurn } from '../stores/chat';
import { modelKey, parseModelKey, selectableModels, useData } from '../stores/data';

export function ChatView({ conversationId, messageId }: { conversationId?: string; messageId?: string }) {
  const { conversations, navigate, showError, personas } = useData();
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
  const { accounts, models: allModels, providers, personas, showError, navigate } = useData();
  const models = useMemo(() => selectableModels(allModels, providers), [allModels, providers]);
  const messages = useChat((s) => s.messages[conversation.id]);
  const live = useChat(useShallow((s) => Object.values(s.live).filter((l) => l.conversationId === conversation.id)));
  const liveTurn = live[0];
  const [accountId, setAccountId] = useState<string | null>(conversation.defaultAccountId);
  // "provider::id" so the same model id under two providers stays distinct; '' = default.
  const [modelChoice, setModelChoice] = useState<string>(
    conversation.defaultModelId ? modelKey(conversation.defaultProviderId ?? '', conversation.defaultModelId) : '',
  );
  const choice = parseModelKey(modelChoice);
  const [text, setText] = useState('');
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => {
    useChat.getState().loadConversation(conversation.id).catch(showError);
  }, [conversation.id, showError]);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (highlightId) {
      el.querySelector(`[data-id="${highlightId}"]`)?.scrollIntoView({ block: 'center' });
    } else if (stick.current) {
      el.scrollTop = el.scrollHeight;
    }
  }, [messages, liveTurn?.text, highlightId]);

  const account = accounts.find((a) => a.id === accountId) ?? null;
  const send = async () => {
    const body = text.trim();
    if (!body || liveTurn) return;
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
          <span className="spacer" />
          {liveTurn ? (
            <button className="danger" onClick={() => void useChat.getState().abort(liveTurn.turnId).catch(showError)}>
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

function MessageView({ message, live, accounts, highlight }: { message: Message; live?: LiveTurn; accounts: AccountView[]; highlight: boolean }) {
  const label = (id: string | null) => accounts.find((a) => a.id === id)?.label ?? 'deleted account';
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
        {text || !streaming ? <Markdown text={text} streaming={streaming} /> : <span className="muted cursor">Waiting for {label(servingAccount)}</span>}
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
        {!streaming && <span>{formatTime(message.createdAt)}</span>}
      </div>
    </div>
  );
}
