import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { requestSchemas, type InvokeChannel } from '@shared/ipc';

/** Every property name in a request schema, as `a.b[].c`. */
function properties(channel: InvokeChannel): string[] {
  let schema: unknown;
  try {
    schema = z.toJSONSchema(requestSchemas[channel], { io: 'input', unrepresentable: 'any' });
  } catch {
    return []; // z.void(): the channel takes nothing.
  }
  const out: string[] = [];
  const alternatives = (n: Record<string, unknown>) =>
    (['anyOf', 'oneOf', 'allOf'] as const).flatMap((k) => (n[k] as Record<string, unknown>[] | undefined) ?? []);
  // A direction (`dir: -1 | 1`) is not a folder: only fields that can hold text count.
  const holdsText = (n: Record<string, unknown>): boolean =>
    n.type === 'string' || (n.type === 'array' && holdsText((n.items ?? {}) as Record<string, unknown>)) || alternatives(n).some(holdsText);
  const walk = (node: unknown, at: string) => {
    if (!node || typeof node !== 'object') return;
    const n = node as Record<string, unknown>;
    for (const [key, child] of Object.entries((n.properties as Record<string, Record<string, unknown>> | undefined) ?? {})) {
      if (holdsText(child)) out.push(at ? `${at}.${key}` : key);
      walk(child, at ? `${at}.${key}` : key);
    }
    if (n.items) walk(n.items, `${at}[]`);
    // The values of a record (`{ [name]: value }`).
    if (n.additionalProperties) walk(n.additionalProperties, `${at}{}`);
    for (const alt of alternatives(n)) walk(alt, at);
  };
  walk(schema, '');
  return out;
}

const PATH_LIKE = /(^|\.|\[\])(path|paths|dir|dirs|file|folder|cwd|[a-z]+(Path|Dir|File|Folder))$/;

/**
 * The request fields that name a place on disk, each with the reason it is safe. A path Brian reads,
 * writes or deletes under otherwise comes from a file dialog the main process shows.
 */
const ALLOWED: Record<string, string> = {
  'accounts:create configDir':
    'The folder a CLI account signs in from, typed in Settings: an absolute path on one line. The CLI loads its settings from it and Brian writes the account’s skills into it, so the main process asks about it in its own dialog, with the path shown (test/ipcDispatch.test.ts).',
  'app:openFile path':
    "Resolved first and refused unless it is a file inside the attachments folder in Brian's data folder; only documents are opened (test/producedFile.test.ts).",
  'skills:create files[].path': "A name inside the skill's own folder: absolute, `..` and hidden names are refused.",
  'skills:update patch.files[].path': 'As for skills:create.',
};

describe('paths in the IPC contract', () => {
  it('no channel takes a place on disk from the page, apart from the listed ones', () => {
    const found = (Object.keys(requestSchemas) as InvokeChannel[]).flatMap((c) =>
      properties(c)
        .filter((p) => PATH_LIKE.test(p))
        .map((p) => `${c} ${p}`),
    );
    expect(found.sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  it('no field asks for an absolute path, whatever it is called, apart from the listed ones', () => {
    // A field named `localRepos` held folders and passed the check by name: this one goes by what the schema demands.
    const found: string[] = [];
    const walk = (node: unknown, at: string) => {
      if (!node || typeof node !== 'object') return;
      if (Array.isArray(node)) return node.forEach((n) => walk(n, at));
      const n = node as Record<string, unknown>;
      if (typeof n.pattern === 'string' && /^\^\\?\//.test(n.pattern)) found.push(at);
      for (const [key, child] of Object.entries(n))
        walk(child, key === 'properties' || key === 'items' || key === 'additionalProperties' ? at : `${at}.${key}`);
    };
    for (const channel of Object.keys(requestSchemas) as InvokeChannel[]) {
      try {
        walk(z.toJSONSchema(requestSchemas[channel], { io: 'input', unrepresentable: 'any' }), channel);
      } catch {
        // z.void(): the channel takes nothing.
      }
    }
    expect([...new Set(found.map((f) => f.split('.')[0]))]).toEqual(['accounts:create']);
    expect(requestSchemas['github:setSettings'].parse({ localRepos: { 'acme/web': '/Users/name/elsewhere' } })).toEqual({});
  });

  it('imports and exports take no path: the file or folder is chosen in a dialog', () => {
    for (const channel of ['config:export', 'config:import', 'runbooks:import', 'runbooks:export', 'skills:import'] as const) {
      expect(requestSchemas[channel].safeParse(undefined).success, channel).toBe(true);
      for (const sent of [{ path: '/Users/name/.ssh/id_ed25519' }, { paths: ['/etc/passwd'] }, { dir: '/Users/name' }])
        expect(requestSchemas[channel].safeParse(sent).success, `${channel} ${JSON.stringify(sent)}`).toBe(false);
    }
    // A repository's checkout is chosen in a folder dialog and checked to be a clone of it; the page can only clear it.
    expect(requestSchemas['repos:update'].safeParse({ id: 'r1', patch: { localPath: '/Users/name' } }).success).toBe(false);
    expect(requestSchemas['repos:update'].safeParse({ id: 'r1', patch: { localPath: null } }).success).toBe(true);
    // These keep their other fields; a path sent along is dropped before the handler sees the request.
    expect(requestSchemas['skills:export'].parse({ id: 's1', path: '/Users/name' })).toEqual({ id: 's1' });
    expect(requestSchemas['setup:choose'].parse({ choice: 'import', path: '/Users/name/config.json' })).toEqual({ choice: 'import' });
  });
});
