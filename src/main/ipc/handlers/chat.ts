import type { chatRequests } from '@shared/ipc/chat';
import { readBrainSettings } from '../../brain/indexer';
import type { AreaHandlers, HandlerDeps } from './deps';

export function chatHandlers(d: HandlerDeps) {
  const { repos } = d;
  /** persona_used: a persona with actual instructions attached to a conversation. */
  const trackPersona = (conversationId: string, personaId: string | null) => {
    const p = personaId ? repos.personas.get(personaId) : null;
    if (p?.systemPrompt.trim()) d.tracker.track('persona_used', { refKind: 'conversation', refId: conversationId, meta: { personaId: p.id } });
  };

  return {
    'personas:list': () => repos.personas.list(),
    'personas:create': (r) => repos.personas.create(r.name, r.systemPrompt),
    'personas:update': (r) => repos.personas.update(r.id, r.patch),
    'personas:delete': (r) => repos.personas.delete(r.id),
    'conversations:list': (r) => repos.conversations.list(r?.archived ?? false),
    'conversations:get': (r) => {
      const conversation = repos.conversations.get(r.id);
      if (!conversation) throw new Error('Conversation not found');
      return { conversation, messages: repos.messages.list(r.id) };
    },
    'conversations:create': (r) => {
      let c = repos.conversations.create({ personaId: r?.personaId, accountId: r?.accountId, providerId: r?.providerId, modelId: r?.modelId });
      if (!readBrainSettings(repos, false).autoContextDefault) c = repos.conversations.update(c.id, { autoContext: false });
      d.tracker.track('conversation_created', { refKind: 'conversation', refId: c.id });
      trackPersona(c.id, c.personaId);
      d.changed('conversations');
      return c;
    },
    'conversations:update': (r) => {
      const before = repos.conversations.get(r.id);
      const c = repos.conversations.update(r.id, r.patch);
      if (r.patch.personaId !== undefined && r.patch.personaId !== before?.personaId) trackPersona(c.id, c.personaId);
      d.changed('conversations');
      return c;
    },
    'conversations:delete': (r) => {
      if (d.orchestrator.activeTurns().some((t) => t.conversationId === r.id)) throw new Error('Stop the running turn first');
      repos.conversations.delete(r.id);
      d.changed('conversations');
    },
    'chat:send': async (r) => {
      // A discussion binds its checkout (repo tools) and tool budget to the turn; throws while its run is going.
      const ctx = await d.discussions.beforeTurn(r.conversationId);
      // The per-turn picker becomes the conversation default for the next turn.
      repos.conversations.update(r.conversationId, {
        defaultAccountId: r.accountId,
        defaultProviderId: r.modelId ? (r.providerId ?? null) : null,
        defaultModelId: r.modelId,
      });
      const { context, ...toolCtx } = ctx ?? { runId: '' };
      const autoContext = repos.conversations.get(r.conversationId)?.autoContext ?? true;
      const { turnId, userMessage, assistantMessage } = d.orchestrator.send(
        ctx ? { ...r, autoContext, toolCtx: { source: 'chat', ...toolCtx }, ...(context ? { context } : {}) } : { ...r, autoContext },
      );
      d.changed('conversations');
      return { turnId, userMessage, assistantMessage };
    },
    'chat:abort': (r) => d.orchestrator.abort(r.turnId),
    'chat:activeTurns': () => d.orchestrator.activeTurns(),
    'search:query': (r) => {
      const hits = repos.search.query(r.q, r.limit);
      d.tracker.trackSearch(r.q.trim());
      return hits;
    },
  } satisfies AreaHandlers<typeof chatRequests>;
}
