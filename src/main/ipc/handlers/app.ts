import { join as joinPath } from 'node:path';
import type { appRequests } from '@shared/ipc/app';
import { producedFileAction } from '../../lib/producedFile';
import { toolVersions } from '../../platform/cliTools';
import type { AreaHandlers, HandlerDeps } from './deps';

export function appHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'backends:status': () => d.registry.status(),
    'app:openMain': (r) => d.openMain(r?.target),
    'app:hidePopover': () => d.hidePopover(),
    'tools:versions': async () => {
      const since = Date.now() - 14 * 86_400_000;
      const chatErrors = (
        d.db
          .prepare("SELECT error_text FROM messages WHERE status = 'error' AND error_text IS NOT NULL AND created_at >= ? ORDER BY created_at DESC LIMIT 200")
          .all(since) as {
          error_text: string;
        }[]
      ).map((r) => r.error_text);
      return toolVersions(await d.ctx.shellPath(), [...repos.processes.recentErrors(since), ...chatErrors]);
    },
    'tools:list': () => d.tools.list(),
    // A file a model produced: documents open, anything else is only shown in Finder.
    'app:openFile': async (r) => {
      const file = await producedFileAction(joinPath(d.ctx.userDataDir, 'attachments'), r.path);
      if (file.action === 'open') await d.openPath(file.path);
      else d.revealPath(file.path);
      return file.action === 'open' ? 'opened' : 'revealed';
    },
    'app:openDataFolder': () => d.openPath(d.ctx.userDataDir),
  } satisfies AreaHandlers<typeof appRequests>;
}
