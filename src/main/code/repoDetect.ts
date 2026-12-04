import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { git } from '../platform/git';

/** Where people usually keep clones, relative to their home folder (owner/name or name). */
export const CLONE_ROOTS = [
  '',
  'code',
  'src',
  'dev',
  'projects',
  'repos',
  'git',
  'github',
  'workspace',
  'work',
  'Developer',
  'Documents/projects',
  'Documents/code',
  'Documents/GitHub',
  'go/src/github.com',
  'src/github.com',
];

/** Whether `dir` is a git checkout whose origin is `slug` (owner/repo, any URL form). */
export async function isCheckoutOf(dir: string, slug: string, shellPath: string): Promise<boolean> {
  if (!existsSync(join(dir, '.git'))) return false;
  const r = await git(dir, ['remote', 'get-url', 'origin'], { path: shellPath, allowFail: true, timeoutMs: 10_000 });
  const url = r.stdout
    .trim()
    .toLowerCase()
    .replace(/\.git$/, '')
    .replace(/\/+$/, '');
  return r.code === 0 && (url.endsWith(`/${slug.toLowerCase()}`) || url.endsWith(`:${slug.toLowerCase()}`));
}

/** Looks for an existing clone of `slug` in the usual places under the home folder. */
export async function detectCheckout(slug: string, home: string, shellPath: string): Promise<string | null> {
  const [owner, name] = slug.split('/') as [string, string];
  const seen = new Set<string>();
  for (const root of CLONE_ROOTS) {
    for (const dir of [join(home, root, owner, name), join(home, root, name)]) {
      if (seen.has(dir)) continue;
      seen.add(dir);
      if (await isCheckoutOf(dir, slug, shellPath)) return dir;
    }
  }
  return null;
}
