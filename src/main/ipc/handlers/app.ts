import { isAbsolute, join as joinPath, relative as relativePath } from 'node:path';
import type { appRequests } from '@shared/ipc/app';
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
    'app:openFile': (r) => {
      const root = joinPath(d.ctx.userDataDir, 'attachments');
      const rel = relativePath(root, r.path);
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) throw new Error('Only files in the attachments folder can be opened from here');
      return d.openPath(r.path);
    },
    'app:openDataFolder': () => d.openPath(d.ctx.userDataDir),
  } satisfies AreaHandlers<typeof appRequests>;
}
