/** One file's part of a unified diff. */
export interface FileChunk {
  path: string;
  text: string;
  changes: number;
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

export function splitDiff(diff: string): FileChunk[] {
  const parts = diff.split(/(?=^diff --git )/m).filter((p) => p.startsWith('diff --git '));
  return parts.map((text) => {
    const m = /^diff --git a\/(.+?) b\/(.+)$/m.exec(text);
    const changes = text.split('\n').filter((l) => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---')).length;
    return { path: m?.[2] ?? m?.[1] ?? 'unknown', text, changes };
  });
}
