import type { ContextLogEntry } from '@shared/brain';
import { BRAIN_EDIT_KINDS } from '@shared/types';
import type { notesRequests } from '@shared/ipc/notes';
import { brainSuggestions, dismissSuggestion } from '../../brain/suggestions';
import type { AreaHandlers, HandlerDeps } from './deps';

export function notesHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'brain:search': async (r) => {
      d.tracker.trackSearch(r.query);
      return d.brain.search.search(r.query, { kinds: r.kinds, limit: r.limit ?? 20 });
    },
    'brain:notes': (r) => repos.brainNotes.list({ kind: r.kind ?? null, limit: r.limit, offset: r.offset, bodyChars: 400 }),
    'brain:noteSave': (r) => {
      if (!r.id) {
        if (!(BRAIN_EDIT_KINDS as readonly string[]).includes(r.kind)) throw new Error(`New notes can be: ${BRAIN_EDIT_KINDS.join(', ')}`);
        return repos.brainNotes.create({ kind: r.kind, title: r.title, body: r.body, sourceRef: r.sourceRef ?? null, writtenBy: 'user' });
      }
      const cur = repos.brainNotes.get(r.id);
      if (!cur) throw new Error('That note no longer exists');
      // Notes Brian wrote keep their kind (their pages and links depend on it).
      const kind = (BRAIN_EDIT_KINDS as readonly string[]).includes(cur.kind) && (BRAIN_EDIT_KINDS as readonly string[]).includes(r.kind) ? r.kind : cur.kind;
      // Saving a note in the Brain tab is the user reading it: from here on it is theirs.
      return repos.brainNotes.update(r.id, {
        kind,
        title: r.title,
        body: r.body,
        writtenBy: 'user',
        ...(r.sourceRef !== undefined ? { sourceRef: r.sourceRef } : {}),
      });
    },
    'brain:noteDelete': (r) => repos.brainNotes.delete(r.id),
    'brain:suggestions': () => brainSuggestions(repos, d.db),
    'brain:addSuggestion': (r) => {
      const s = brainSuggestions(repos, d.db).find((x) => x.key === r.key);
      if (!s) throw new Error('That suggestion is gone (already a note, or dismissed)');
      return repos.brainNotes.create({ kind: s.kind, title: s.title, body: s.body, sourceRef: s.sourceRef, writtenBy: 'user' });
    },
    'brain:dismissSuggestion': (r) => dismissSuggestion(repos, r.key),
    'brain:contextLog': (r) =>
      (
        d.db.prepare("SELECT ref_id, meta_json, created_at FROM app_events WHERE kind = 'brain_retrieval' ORDER BY created_at DESC LIMIT ?").all(r.limit) as {
          ref_id: string | null;
          meta_json: string;
          created_at: number;
        }[]
      ).map((row): ContextLogEntry => {
        const m = JSON.parse(row.meta_json) as { conversationId?: string; origin?: string; tokens?: number; sources?: string[] };
        const msg = row.ref_id ? repos.messages.get(row.ref_id) : null;
        const used = msg?.meta.contextUsed ?? [];
        return {
          at: row.created_at,
          conversationId: m.conversationId ?? msg?.conversationId ?? null,
          messageId: row.ref_id,
          origin: m.origin ?? 'user',
          tokens: m.tokens ?? 0,
          sources: (m.sources ?? []).map((id) => {
            const u = used.find((x) => x.id === id);
            const n = u ? null : repos.brainNotes.get(id);
            return { id, kind: u?.kind ?? n?.kind ?? '?', title: u?.title ?? n?.title ?? '(deleted note)' };
          }),
        };
      }),
    'notes:get': (r) => {
      const note = repos.brainNotes.get(r.id);
      if (!note) throw new Error('Note not found');
      return note;
    },
  } satisfies AreaHandlers<typeof notesRequests>;
}
