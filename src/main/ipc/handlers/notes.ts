import type { notesRequests } from '@shared/ipc/notes';
import type { AreaHandlers, HandlerDeps } from './deps';

export function notesHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'notes:get': (r) => {
      const note = repos.brainNotes.get(r.id);
      if (!note) throw new Error('Note not found');
      return note;
    },
  } satisfies AreaHandlers<typeof notesRequests>;
}
