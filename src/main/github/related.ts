import { rankRepos } from '../code/rankRepos';

/** At most this many related repos are checked out for one review. */
export const MAX_RELATED = 5;
/** Repo names shorter than this (api, web, docs) match too much ordinary text to count as named. */
const MIN_NAME = 6;
/** How much of the diff is scanned for repo names. */
const DIFF_SCAN_CHARS = 400_000;

export interface RelatedPick {
  slug: string;
  why: 'listed' | 'named';
}

/**
 * The repos an agent review also reads: the PR repo's own list (Settings › Repos › Related repos)
 * first, then other listed repos the PR names (title and description count three times, the diff
 * once), best first, up to MAX_RELATED. Short generic names never count as named.
 */
export function pickRelated(input: { prRepo: string; fixed: string[]; candidates: string[]; title: string; body: string; diff: string }): RelatedPick[] {
  const self = input.prRepo.toLowerCase();
  const out: RelatedPick[] = [];
  const seen = new Set([self]);
  for (const s of input.fixed) {
    if (seen.has(s.toLowerCase()) || out.length >= MAX_RELATED) continue;
    seen.add(s.toLowerCase());
    out.push({ slug: s, why: 'listed' });
  }
  const specific = input.candidates.filter((s) => {
    const name = s.split('/').pop() ?? s;
    return !seen.has(s.toLowerCase()) && (name.length >= MIN_NAME || /[-_]/.test(name));
  });
  const named = rankRepos(specific, [
    { text: `${input.title}\n${input.body}`, weight: 3 },
    { text: input.diff.slice(0, DIFF_SCAN_CHARS), weight: 1 },
  ]);
  for (const s of named) {
    if (out.length >= MAX_RELATED) break;
    out.push({ slug: s, why: 'named' });
  }
  return out;
}

/** The prompt section naming each related repo's read-only checkout. */
export function relatedSection(checkouts: { slug: string; dir: string; branch: string; head: string; why: RelatedPick['why'] }[]): string {
  if (!checkouts.length) return '';
  return [
    '## Related repositories (read-only, default branch)',
    'These repositories may use, or be used by, the code this PR changes. Check whether the change breaks them: callers of changed functions or endpoints, shared types and schemas, events, config keys, client libraries. Search them with Grep and read with Read; they are not part of the diff.',
    ...checkouts.map(
      (c) => `- ${c.slug} at \`${c.dir}\` (${c.branch} ${c.head.slice(0, 7)}; ${c.why === 'listed' ? 'listed as related to this repo' : 'named in this PR'})`,
    ),
    "Report a problem in another repository only when you found the code there that breaks, and cite it as `owner/repo:path:line` in the finding text (comments can only anchor to this PR's diff).",
  ].join('\n');
}
