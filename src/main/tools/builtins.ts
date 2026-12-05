import { z } from 'zod';
import { BRAIN_PUT_KINDS, type PrRow } from '@shared/types';
import type { Repos } from '../db/repos/index';
import type { DB } from '../db/db';
import type { GhClient } from '../github/client';
import { metricsSummary } from '../metrics/metrics';
import type { ToolDef, ToolRegistry } from './registry';
import { webFetch } from './webFetch';
import type { BrainSearch } from '../brain/search';
import { redactNote } from '../brain/text';
import { DEFAULT_INLINE_DIFF_CHARS, diffIndex, numberDiff, numberedFileDiffs } from '../github/reviews';

export interface BuiltinDeps {
  repos: Repos;
  db: DB;
  gh: Pick<GhClient, 'prDiff' | 'unresolvedThreads'>;
  /** Hybrid search; without it brain_search is full-text only. */
  brainSearch?: Pick<BrainSearch, 'search'>;
}

const prId = z.string().min(3).max(300).describe('PR id as "owner/repo#number"');

function prLine(p: PrRow): string {
  const badges = [
    p.isMine ? 'mine' : `by ${p.authorLogin ?? 'unknown'}`,
    p.isDraft ? 'draft' : null,
    p.reviewDecision?.toLowerCase().replace('_', ' ') ?? null,
    p.myReviewRequested ? 'my review requested' : null,
    p.ciState ? `CI ${p.ciState}` : null,
    p.mergeState ? `merge ${p.mergeState.toLowerCase()}` : null,
  ].filter(Boolean);
  return `- ${p.id}: ${p.title} (${badges.join(', ')}) ${p.url}`;
}

/** Brian's built-in tools. */
export function registerBuiltins(reg: ToolRegistry, d: BuiltinDeps): void {
  const { repos } = d;
  const pr = (id: string) => {
    const p = repos.prs.get(id);
    if (!p) throw new Error(`Unknown PR ${id} (use prs_list to see ids)`);
    return p;
  };
  // A review reads a large diff file by file: fetch it once per couple of minutes, not per file.
  const diffs = new Map<string, { at: number; diff: string }>();
  const diffOf = async (url: string) => {
    const hit = diffs.get(url);
    if (hit && Date.now() - hit.at < 120_000) return hit.diff;
    const diff = await d.gh.prDiff(url);
    diffs.set(url, { at: Date.now(), diff });
    return diff;
  };
  const tools: ToolDef<never>[] = [
    tool({
      name: 'web_fetch',
      description: 'Fetch a public web page (http/https) and return its readable text, up to 50,000 characters. Private network addresses are refused.',
      inputSchema: z.object({ url: z.string().url().describe('The http(s) URL to fetch') }),
      readOnly: true,
      run: (i, ctx) => webFetch(i.url, { signal: ctx.signal }),
    }),
    tool({
      name: 'brain_search',
      description:
        "Search the user's brain: notes, people, services, decisions, digests, PR reviews, investigations and other saved documents. Full text plus meaning (when embeddings are on). Returns id, kind, title, snippet, score and source; read one with brain_get.",
      inputSchema: z.object({
        query: z.string().min(1).max(500),
        kinds: z
          .array(z.string().min(1).max(40))
          .max(12)
          .optional()
          .describe('Only these note kinds (e.g. investigation, review, service, person, decision, digest)'),
        limit: z.number().int().min(1).max(30).optional(),
      }),
      readOnly: true,
      run: async (i, ctx) => {
        const limit = i.limit ?? 10;
        if (d.brainSearch) {
          const { hits } = await d.brainSearch.search(i.query, { kinds: i.kinds, limit, signal: ctx.signal });
          if (!hits.length) return `No brain notes match "${i.query}".`;
          return hits
            .map(
              (h) =>
                `- ${h.id} [${h.kind}] ${h.title}${h.sourceRef ? ` (source: ${h.sourceRef})` : ''} · score ${h.score.toFixed(3)}${h.similarity !== null ? ` · similarity ${h.similarity.toFixed(2)}` : ''}\n  ${h.snippet}`,
            )
            .join('\n');
        }
        const hits = repos.brainNotes.search(i.query, limit).filter((h) => !i.kinds?.length || i.kinds.includes(h.kind));
        if (!hits.length) return `No brain notes match "${i.query}".`;
        return hits.map((h) => `- ${h.id} [${h.kind}] ${h.title}${h.sourceRef ? ` (${h.sourceRef})` : ''}\n  ${h.snippet.replace(/\s+/g, ' ')}`).join('\n');
      },
    }),
    tool({
      name: 'brain_get',
      description: 'Read one brain note in full by id (from brain_search).',
      inputSchema: z.object({ id: z.string().min(1).max(64) }),
      readOnly: true,
      run: async (i) => {
        const n = repos.brainNotes.get(i.id);
        if (!n) throw new Error(`No brain note ${i.id}`);
        const by = n.writtenBy === 'model' ? ' · written by a model, not reviewed' : '';
        return `# ${n.title}\nkind: ${n.kind}${n.sourceRef ? ` · source: ${n.sourceRef}` : ''} · updated ${new Date(n.updatedAt).toISOString()}${by}\n\n${redactNote(n.kind, n.body)}`;
      },
    }),
    tool({
      name: 'brain_put',
      description: "Save a note to the user's brain (local only). Use for facts, decisions and findings worth remembering.",
      inputSchema: z.object({
        kind: z.enum(BRAIN_PUT_KINDS).describe('What the note is about (service: a service you own; investigation: an on-call finding)'),
        title: z.string().min(1).max(200),
        body: z.string().min(1).max(50_000).describe('Markdown'),
      }),
      readOnly: false,
      taskKind: 'brain.write',
      describeWrite: (i) => ({ title: `Save brain note: ${i.title}`, preview: `**${i.kind}: ${i.title}**\n\n${i.body.slice(0, 2000)}` }),
      run: async (i) => {
        const n = repos.brainNotes.create({ kind: i.kind, title: i.title, body: i.body, sourceRef: null });
        return `Saved brain note ${n.id}: ${n.title}`;
      },
    }),
    tool({
      name: 'prs_list',
      description:
        'List open pull requests Brian tracks (mine, my team, review requests) with review decision, CI and merge state. Filter by mine, requested of me, or repo.',
      inputSchema: z.object({
        mine: z.boolean().optional().describe('Only my PRs'),
        requestedOfMe: z.boolean().optional().describe('Only PRs requesting my review'),
        repo: z.string().max(200).optional().describe('owner/repo'),
        includeDrafts: z.boolean().optional(),
      }),
      readOnly: true,
      run: async (i) => {
        const rows = repos.prs
          .listOpen()
          .filter(
            (p) =>
              (i.mine === undefined || p.isMine === i.mine) &&
              (!i.requestedOfMe || p.myReviewRequested) &&
              (!i.repo || p.repo === i.repo) &&
              (i.includeDrafts || !p.isDraft),
          );
        if (!rows.length) return 'No open PRs match.';
        return rows.map(prLine).join('\n');
      },
    }),
    tool({
      name: 'pr_get',
      description: 'Details of one tracked PR: badges, size, branches, unresolved threads and the latest local review.',
      inputSchema: z.object({ id: prId }),
      readOnly: true,
      run: async (i) => {
        const p = pr(i.id);
        const review = repos.prReviews.forPr(p.id).find((r) => r.status === 'done');
        const threads = repos.prs.threadCounts().get(p.id)?.unresolved;
        return [
          prLine(p),
          `+${p.additions ?? '?'} −${p.deletions ?? '?'} in ${p.changedFiles ?? '?'} files · ${p.headRef} → ${p.baseRef} · head ${p.headSha}`,
          `Unresolved review threads: ${threads ?? 'not checked'}`,
          `Labels: ${repos.prs.labels(p.id).join(', ') || 'none'}`,
          review ? `Latest local review (${new Date(review.createdAt).toISOString()}): brain note ${review.noteId}` : 'No local review yet.',
        ].join('\n');
      },
    }),
    tool({
      name: 'pr_diff',
      description:
        'The diff of a tracked PR, numbered (new-file line numbers; L<n> for removed lines). Pass `path` (one file or a list) to read those files; without it a small diff comes whole and a large one as the list of changed files.',
      inputSchema: z.object({ id: prId, path: z.union([z.string().min(1).max(500), z.array(z.string().min(1).max(500)).min(1).max(20)]).optional() }),
      readOnly: true,
      run: async (i) => {
        const diff = await diffOf(pr(i.id).url);
        if (i.path) return numberedFileDiffs(diff, Array.isArray(i.path) ? i.path : [i.path]);
        if (diff.length <= DEFAULT_INLINE_DIFF_CHARS) return numberDiff(diff.trimEnd());
        return `The diff is ${diff.length.toLocaleString('en-US')} characters. Call pr_diff again with \`path\` for the files you need:\n${diffIndex(diff)}`;
      },
    }),
    tool({
      name: 'pr_comments',
      description: 'Unresolved review threads on a tracked PR, with each comment.',
      inputSchema: z.object({ id: prId }),
      readOnly: true,
      run: async (i) => {
        const p = pr(i.id);
        if (!p.nodeId) throw new Error('This PR has no GitHub node id yet; refresh PRs');
        const threads = await d.gh.unresolvedThreads(p.nodeId);
        if (!threads.length) return 'No unresolved review threads.';
        return threads
          .map(
            (t) =>
              `### ${t.path ?? '(general)'}${t.line ? `:${t.line}` : ''}${t.isOutdated ? ' (outdated)' : ''}\n${t.comments.map((c) => `- **${c.author ?? 'someone'}**: ${c.body}`).join('\n')}`,
          )
          .join('\n\n');
      },
    }),
    tool({
      name: 'metrics_summary',
      description: 'How much Brian has been used in a range: counts per activity kind (chat turns, agent runs, reviews, proposals…) and derived rates.',
      inputSchema: z.object({ range: z.enum(['7d', '30d', '90d', 'all']).optional() }),
      readOnly: true,
      run: async (i) => {
        const days = { '7d': 7, '30d': 30, '90d': 90, all: null }[i.range ?? '7d'];
        const now = Date.now();
        const m = metricsSummary(
          d.db,
          { from: days ? now - days * 86_400_000 : null, to: now },
          { account: (id) => repos.accounts.get(id)?.label ?? id, provider: (id) => id },
        );
        const kinds = m.kinds.filter((k) => k.count).map((k) => `${k.kind}: ${k.count}`);
        return [`Range: ${i.range ?? '7d'}`, ...m.tiles.map((t) => `${t.label}: ${t.value}`), 'By kind:', ...(kinds.length ? kinds : ['(no activity)'])].join(
          '\n',
        );
      },
    }),
  ];
  for (const t of tools) reg.register(t);
}

function tool<S extends z.ZodType>(t: Omit<ToolDef<z.output<S>>, 'source' | 'inputSchema'> & { inputSchema: S }): ToolDef<never> {
  return { ...t, source: 'brian' } as unknown as ToolDef<never>;
}
