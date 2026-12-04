import { isAbsolute, relative } from 'node:path';
import { PIPELINE_TOOLS } from '../pipeline/tools';

/**
 * Full coverage for agent reviews: which changed files the agent actually read, judged from its
 * tool calls. A file counts as read when the agent opened it (Read, cat/head/tail/wc), or read its
 * diff: `repo_diff` with its path on Claude Code; on Codex, which has a shell, `git diff … --
 * <path>`, a folder or glob pathspec covering it, or a whole-range `git diff` with no paths.
 * Searching (Grep, Glob, git grep) and listing the changed files don't count.
 */

/** Shell words of one command, honouring single and double quotes (no expansion). */
export function shellWords(command: string): string[] {
  const words: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  let has = false;
  for (const ch of command) {
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
      has = true;
    } else if (/\s/.test(ch)) {
      if (has || cur) words.push(cur);
      cur = '';
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has || cur) words.push(cur);
  return words;
}

const READERS = new Set(['cat', 'head', 'tail', 'wc', 'less']);

function globRegex(glob: string): RegExp {
  const re = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\/?/g, '\u0000')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    // eslint-disable-next-line no-control-regex -- NUL is the placeholder that stands for ** above
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${re}$`);
}

/** Does a path argument (file, folder or glob) cover `file`? */
function covers(arg: string, file: string): boolean {
  if (!arg) return false;
  if (arg === file) return true;
  if (/[*?]/.test(arg)) return globRegex(arg).test(file);
  const dir = arg.replace(/\/+$/, '');
  return dir === '.' || file.startsWith(`${dir}/`);
}

export interface ReadSet {
  /** Path arguments (repo-relative) the agent read. */
  paths: string[];
  /** A `git diff` over the whole range with no paths: every file's diff was shown. */
  all: boolean;
}

export function readSet(toolUses: { name: string; input: unknown }[], cwd: string): ReadSet {
  const paths: string[] = [];
  let all = false;
  const norm = (p: string) => {
    const rel = isAbsolute(p) ? relative(cwd, p) : p;
    return rel.replace(/^\.\//, '');
  };
  for (const t of toolUses) {
    const input = (t.input ?? {}) as Record<string, unknown>;
    if (t.name === 'Read' && typeof input.file_path === 'string') {
      paths.push(norm(input.file_path));
      continue;
    }
    if (t.name === PIPELINE_TOOLS.diff) {
      paths.push(...(Array.isArray(input.path) ? input.path : [input.path]).filter((x): x is string => typeof x === 'string').map(norm));
      continue;
    }
    if (t.name !== 'Bash' || typeof input.command !== 'string') continue;
    for (const segment of input.command.split(/&&|\|\||;|\|/)) {
      const w = shellWords(segment.trim());
      if (!w.length) continue;
      if (w[0] === 'git' && (w[1] === 'diff' || w[1] === 'show')) {
        // --stat, --name-only and the like list files without showing their changes.
        if (w.some((a) => /^--(stat|numstat|shortstat|name-only|name-status|summary|dirstat)/.test(a))) continue;
        const dd = w.indexOf('--');
        if (dd >= 0)
          paths.push(
            ...w
              .slice(dd + 1)
              .filter((a) => !a.startsWith('-'))
              .map(norm),
          );
        else if (w[1] === 'diff') all = true;
      } else if (READERS.has(w[0]!)) {
        paths.push(
          ...w
            .slice(1)
            .filter((a) => !a.startsWith('-') && !/^\d+$/.test(a))
            .map(norm),
        );
      }
    }
  }
  return { paths, all };
}

/** The required files split into read and unread. */
export function coverageOf(required: string[], read: ReadSet): { read: string[]; unread: string[] } {
  if (read.all) return { read: [...required], unread: [] };
  const done = required.filter((f) => read.paths.some((p) => covers(p, f)));
  return { read: done, unread: required.filter((f) => !done.includes(f)) };
}

/** Sends the agent back for the files it skipped (one more run, which writes the whole review again). */
export function followUpPrompt(original: string, draft: string, unread: string[], how: string): string {
  return [
    original,
    '',
    '## Your first draft',
    'You already reviewed this PR and wrote the draft below, but you did not read every changed source and test file.',
    '',
    draft,
    '',
    '## Files you have not read yet',
    `Read the diff of each of these now with ${how}, and open the file where the diff isn't enough:`,
    ...unread.map((f) => `- ${f}`),
    '',
    'Check whether they change your findings, questions or verdict, then write the complete review again in the same format (not a list of changes), ending with the brian-review block.',
  ].join('\n');
}
