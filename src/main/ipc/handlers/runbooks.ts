import type { runbooksRequests } from '@shared/ipc/runbooks';
import type { AreaHandlers, HandlerDeps } from './deps';

export function runbooksHandlers(d: HandlerDeps) {
  const { repos } = d;

  return {
    'runbooks:list': () => repos.runbooks.list(),
    'runbooks:create': (r) => {
      d.runbooks.validate(r);
      const rb = repos.runbooks.create(r);
      d.oncallExtras.changed();
      return rb;
    },
    'runbooks:update': (r) => {
      d.runbooks.validate(r.patch);
      const rb = repos.runbooks.update(r.id, r.patch);
      d.oncallExtras.changed();
      return rb;
    },
    'runbooks:delete': (r) => {
      repos.runbooks.delete(r.id);
      d.oncallExtras.changed();
    },
    'runbooks:move': (r) => {
      const list = repos.runbooks.move(r.id, r.dir);
      d.oncallExtras.changed();
      return list;
    },
    'runbooks:test': (r) => d.runbooks.test(r?.draft),
    'runbooks:import': async (r) => {
      const paths = r?.paths ?? (await d.pickFiles([{ name: 'Markdown', extensions: ['md', 'markdown'] }]));
      const out = paths.length ? await d.runbooks.importFiles(paths) : { imported: 0, updatedDefault: false, errors: [] };
      d.oncallExtras.changed();
      return out;
    },
    'runbooks:export': async (r) => {
      const dir = r?.dir ?? (await d.pickFolder());
      return dir ? d.runbooks.exportTo(dir) : null;
    },
  } satisfies AreaHandlers<typeof runbooksRequests>;
}
