/** One file's part of a unified diff. */
export interface FileChunk {
  path: string;
  text: string;
  changes: number;
}

/** Lines of each file that GitHub accepts inline comments on: RIGHT = new file, LEFT = old file. */
export type DiffLineMap = Map<string, { right: Set<number>; left: Set<number> }>;

export function diffLineMap(diff: string): DiffLineMap {
  const map: DiffLineMap = new Map();
  for (const c of splitDiff(diff)) {
    const entry = { right: new Set<number>(), left: new Set<number>() };
    map.set(c.path, entry);
    walkHunks(c.text, (kind, oldN, newN) => {
      if (kind !== '-') entry.right.add(newN);
      if (kind !== '+') entry.left.add(oldN);
    });
  }
  return map;
}

/**
 * Calls `fn` for each hunk line with its old/new line numbers, using the header's counts to
 * know where a hunk ends (so a trailing blank line is never mistaken for context).
 * Returns the per-line numbering for `numberDiff`.
 */
function walkHunks(text: string, fn?: (kind: ' ' | '+' | '-', oldN: number, newN: number) => void): (string | null)[] {
  const gutter: (string | null)[] = [];
  let oldN = 0;
  let newN = 0;
  let oldLeft = 0;
  let newLeft = 0;
  for (const l of text.split('\n')) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l);
    if (h) {
      oldN = Number(h[1]);
      oldLeft = h[2] === undefined ? 1 : Number(h[2]);
      newN = Number(h[3]);
      newLeft = h[4] === undefined ? 1 : Number(h[4]);
      gutter.push(null);
      continue;
    }
    if (oldLeft <= 0 && newLeft <= 0) {
      gutter.push(null);
      continue;
    }
    if (l.startsWith('+')) {
      fn?.('+', oldN, newN);
      gutter.push(String(newN++));
      newLeft--;
    } else if (l.startsWith('-')) {
      fn?.('-', oldN, newN);
      gutter.push(`L${oldN++}`);
      oldLeft--;
    } else if (l.startsWith(' ') || l === '') {
      fn?.(' ', oldN, newN);
      gutter.push(String(newN));
      oldN++;
      newN++;
      oldLeft--;
      newLeft--;
    } else gutter.push(null); // "\ No newline at end of file"
  }
  return gutter;
}

/**
 * The diff with a line-number gutter, so findings and inline comments cite real lines:
 * new-file numbers for added and context lines, `L<n>` (old file) for removed lines.
 */
export function numberDiff(text: string): string {
  const gutter = walkHunks(text);
  return text
    .split('\n')
    .map((l, i) => (gutter[i] ? `${gutter[i]!.padStart(6)} ${l}` : l))
    .join('\n');
}

/**
 * Which files to send first when a diff is over the cap: source (0), then tests (1), then
 * generated, lock, vendored and snapshot files (2).
 */
export function fileTier(path: string): 0 | 1 | 2 {
  const p = path.toLowerCase();
  if (
    /(^|\/)(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|go\.sum|cargo\.lock|poetry\.lock|gemfile\.lock|composer\.lock)$/.test(p) ||
    /(^|\/)(vendor|node_modules|dist|build|generated|__generated__)\//.test(p) ||
    /(\.min\.(js|css)|\.snap|\.pb\.go|_pb2\.py|\.generated\.\w+|_generated\.\w+|\.lock)$/.test(p)
  ) {
    return 2;
  }
  if (
    /(^|\/)(__tests__|tests?|spec|e2e|fixtures?|testdata)\//.test(p) ||
    /(_test\.go|\.(test|spec)\.[jt]sx?|_spec\.rb|test_[^/]*\.py|_test\.py|tests?\.[a-z]+)$/.test(p)
  )
    return 1;
  return 0;
}

/** Diffs at most this long go into prompts whole; longer ones are read per file with a tool. */
export const DEFAULT_INLINE_DIFF_CHARS = 20_000;

/** The named files' diffs, numbered like a review prompt (unknown paths are said so). */
export function numberedFileDiffs(diff: string, paths: string[]): string {
  const chunks = splitDiff(diff);
  return paths
    .map((p) => {
      const want = p.replace(/^\.?\//, '');
      const c = chunks.find((x) => x.path === want);
      return c ? numberDiff(c.text.trimEnd()) : `(${want} is not changed in this diff)`;
    })
    .join('\n');
}

/** The changed files, source first (then tests, then generated/lock files), with their diff sizes. */
export function diffIndex(diff: string): string {
  return splitDiff(diff)
    .sort((a, b) => fileTier(a.path) - fileTier(b.path) || b.changes - a.changes)
    .map((c) => `- ${c.path} (${c.changes} changed line${c.changes === 1 ? '' : 's'}, ${c.text.length.toLocaleString('en-US')} chars)`)
    .join('\n');
}

/**
 * The diff section of a prompt when the diff is too long to inline: the files in review order
 * and how to read each one (`how` names the tool or command, with <path> for the file).
 */
export function fetchDiffSection(diff: string, how: string): string {
  return [
    `The diff is ${diff.length.toLocaleString('en-US')} characters, so it is not included. Read each changed file's diff yourself with ${how}. ` +
      'File diffs come numbered like this: new-file line numbers, `L<n>` for removed lines; cite those numbers. ' +
      'Read the diff of every source and test file listed below before you write the review, source first; generated files and lockfiles only when they matter.',
    '',
    'Files in review order:',
    diffIndex(diff),
  ].join('\n');
}

export function splitDiff(diff: string): FileChunk[] {
  const parts = diff.split(/(?=^diff --git )/m).filter((p) => p.startsWith('diff --git '));
  return parts.map((text) => {
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(text);
    const changes = text.split('\n').filter((l) => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---')).length;
    return { path: m?.[2] ?? m?.[1] ?? 'unknown', text, changes };
  });
}
