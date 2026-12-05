import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Account, StreamEvent } from '@shared/types';
import { claudeArgs } from '../src/main/backends/claude-cli';
import { GhClient, type GhPrDetails } from '../src/main/github/client';
import { PrReviewer, REVIEW_AGENT_TOOLS, REVIEW_GIT_TOOLS, buildReviewPrompt, fileTier, parseReviewDraft, diffLineMap } from '../src/main/github/reviews';
import { Jobs } from '../src/main/jobs/jobs';
import { FakeBackend } from './helpers/backends';
import { prRow, testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';

const tmp = mkdtempSync(join(tmpdir(), 'brian-review-agent-'));
afterAll(() => execFileSync('rm', ['-rf', tmp]));
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

/** Origin with main and a PR branch that calls a helper defined outside the diff. */
function makeRepo(): { checkout: string; diff: string } {
  const origin = join(tmp, 'origin.git');
  const seed = join(tmp, 'seed');
  execFileSync('mkdir', ['-p', origin, join(seed, 'src')]);
  sh(origin, 'init', '--bare', '-q');
  sh(seed, 'init', '-q');
  writeFileSync(
    join(seed, 'src/limits.ts'),
    'export const MAX = 10;\n// Returns null when over MAX.\nexport function clamp(n: number): number | null {\n  return n > MAX ? null : n;\n}\n',
  );
  writeFileSync(join(seed, 'src/pay.ts'), 'export function pay(n: number) {\n  return n;\n}\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-qm', 'base');
  sh(seed, 'checkout', '-qb', 'feature');
  writeFileSync(join(seed, 'src/pay.ts'), "import { clamp } from './limits';\nexport function pay(n: number) {\n  return clamp(n)! * 2;\n}\n");
  sh(seed, 'commit', '-qam', 'use clamp');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main', 'feature');
  const diff = sh(seed, 'diff', 'main', 'feature');
  const checkout = join(tmp, 'checkout');
  sh(tmp, 'clone', '-q', origin, checkout);
  return { checkout, diff };
}
const repo = makeRepo();

/** A second repo (main only) that calls pay(): what a related-repo read should find. */
function makeRelated(): string {
  const origin = join(tmp, 'billing.git');
  const seed = join(tmp, 'billing-seed');
  execFileSync('mkdir', ['-p', origin, join(seed, 'lib')]);
  sh(origin, 'init', '--bare', '-q');
  sh(seed, 'init', '-q');
  writeFileSync(join(seed, 'lib/invoice.ts'), "import { pay } from '@o/r';\nexport const total = pay(11);\n");
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-qm', 'base');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main');
  const checkout = join(tmp, 'billing-checkout');
  sh(tmp, 'clone', '-q', origin, checkout);
  return checkout;
}
const billing = makeRelated();

const REVIEW = [
  '## Summary',
  'Uses clamp. Risk **medium**.',
  '',
  '## Findings',
  '**should fix** `src/pay.ts:3`: `clamp` returns null over MAX (src/limits.ts:2), so the non-null assertion multiplies null.',
  '',
  '## Verdict',
  '**request changes**: null path.',
  '',
  '```brian-review',
  JSON.stringify({
    event: 'REQUEST_CHANGES',
    body: 'One null-handling issue.',
    comments: [
      {
        path: 'src/pay.ts',
        line: 3,
        side: 'RIGHT',
        kind: 'finding',
        severity: 'should fix',
        body: '`clamp` returns null above MAX; handle it instead of `!`.',
      },
      { path: 'src/pay.ts', line: 1, side: 'RIGHT', kind: 'question', body: 'Should callers ever pass more than MAX?' },
    ],
  }),
  '```',
].join('\n');

/** Stands in for Claude Code: reads a file outside the diff from its cwd, then reviews. */
class FakeAgent {
  calls: {
    account: string;
    cwd: string;
    prompt: string;
    tools?: string[];
    allowedTools: string[];
    settingsAllow?: string[];
    settingsDeny?: string[];
    addDirs?: string[];
    mcp?: { tools: string[] } | null;
    effort?: string | null;
    appendSystem: string;
    sawLimits: string;
    sawRelated?: string;
  }[] = [];
  limitFor = new Set<string>();
  async *agent(
    account: Account,
    opts: {
      cwd: string;
      prompt: string;
      tools?: string[];
      allowedTools: string[];
      settingsAllow?: string[];
      settingsDeny?: string[];
      addDirs?: string[];
      mcp?: { tools: string[] } | null;
      effort?: string | null;
      appendSystem: string;
    },
  ): AsyncIterable<StreamEvent> {
    const sawLimits = existsSync(join(opts.cwd, 'src/limits.ts')) ? readFileSync(join(opts.cwd, 'src/limits.ts'), 'utf8') : '';
    const rel = opts.addDirs?.[0];
    const sawRelated = rel && existsSync(join(rel, 'lib/invoice.ts')) ? readFileSync(join(rel, 'lib/invoice.ts'), 'utf8') : undefined;
    this.calls.push({ account: account.label, ...opts, sawLimits, sawRelated });
    if (this.limitFor.has(account.label)) {
      yield { type: 'rate_limited', resetsAt: null, message: 'Subscription five_hour limit reached' };
      return;
    }
    if (opts.prompt.includes('## Files you have not read yet')) {
      // Sent back for skipped files: reads their diff, then writes the whole review again.
      yield { type: 'tool_use', id: 't2', name: 'repo_diff', input: { path: 'src/pay.ts' } };
      yield { type: 'text_delta', text: REVIEW };
      yield { type: 'done', servedModel: 'claude-opus-5-5' };
      return;
    }
    yield { type: 'text_delta', text: 'Let me check clamp.' };
    yield { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: 'src/limits.ts' } };
    yield { type: 'text_delta', text: REVIEW };
    yield { type: 'usage', usage: { input: 900, output: 300, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.05 } };
    yield { type: 'done', servedModel: 'claude-opus-5-5' };
  }
}

const echoCli = () =>
  new FakeBackend('claude-cli', async function* () {
    yield {
      type: 'text_delta',
      text: '## Summary\nDiff only.\n\n## Verdict\n**approve**: fine.\n\n```brian-review\n{"event":"APPROVE","body":"Looks good.","comments":[]}\n```',
    };
    yield { type: 'done', servedModel: 'claude-opus-5-5' };
  });

function setup(opts: { withAgent?: boolean } = {}) {
  const { db, repos, tracker } = testDb();
  const details: GhPrDetails = {
    title: 'Use clamp',
    body: '',
    author: 'bob',
    baseRefName: 'main',
    headRefName: 'feature',
    headRefOid: sh(repo.checkout, 'rev-parse', 'origin/feature').trim(),
    files: [{ path: 'src/pay.ts', additions: 2, deletions: 1 }],
    commits: [{ messageHeadline: 'use clamp' }],
  };
  const gh = new GhClient(
    async () => '',
    async (args) => {
      if (args[0] === 'pr' && args[1] === 'view') return JSON.stringify({ ...details, author: { login: 'bob' } });
      if (args[0] === 'pr' && args[1] === 'diff') return repo.diff;
      throw new Error(`unexpected gh ${args.join(' ')}`);
    },
  );
  const echo = echoCli();
  const orchestrator = testOrchestrator({ repos, backends: [echo], tracker });
  const fake = new FakeAgent();
  const usage: number[] = [];
  /** Sessions of Brian's git tools: what each was bound to, and whether it was closed. */
  const gitSessions: { cwd: string; base: string | null; tools: string[]; closed: boolean }[] = [];
  const userDataDir = join(tmp, `ud-${Math.random().toString(36).slice(2)}`);
  const reviewer = new PrReviewer({
    repos,
    gh,
    orchestrator,
    notifier: { notify: () => {} },
    tracker,
    jobs: new Jobs(repos, () => {}),
    onChanged: () => {},
    ...(opts.withAgent === false
      ? {}
      : {
          agent: {
            claude: fake,
            userDataDir,
            shellPath: async () => process.env.PATH ?? '',
            recordUsage: (_a, _m, _s, u) => usage.push(u.reportedCostUsd ?? 0),
            agentTools: async (checkout, tools) => {
              const session = { ...checkout, tools, closed: false };
              gitSessions.push(session);
              return {
                launch: { url: 'http://127.0.0.1:1/mcp', token: 't', configFile: '/data/mcp-tokens/a.json', tools },
                close: () => void (session.closed = true),
              };
            },
          },
        }),
  });
  repos.codeRepos.setLocalPaths({ 'o/r': repo.checkout });
  const a = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max A', config: { configDir: null } });
  const b = repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Max B', config: { configDir: null } });
  repos.prs.upsert(
    prRow({
      repo: 'o/r',
      number: 7,
      title: 'Use clamp',
      authorLogin: 'bob',
      isMine: false,
      inTeam: true,
      myReviewRequested: true,
      additions: 2,
      headRef: 'feature',
      headSha: details.headRefOid,
    }),
    Date.now(),
  );
  return { db, repos, reviewer, fake, echo, usage, gitSessions, a, b, userDataDir };
}

describe('review prompt and draft', () => {
  it('sends source files before tests and generated files when over the cap', () => {
    expect([
      fileTier('src/a.ts'),
      fileTier('src/a.test.ts'),
      fileTier('pkg/x_test.go'),
      fileTier('__tests__/b.tsx'),
      fileTier('package-lock.json'),
      fileTier('api/v1.pb.go'),
    ]).toEqual([0, 1, 1, 1, 2, 2]);
    const file = (path: string, n: number) => `diff --git a/${path} b/${path}\n--- a/${path}\n+++ b/${path}\n@@ -0,0 +1,${n} @@\n${'+x\n'.repeat(n)}`;
    const diff = [file('src/big_test.go', 400), file('src/core.go', 300), file('src/small.go', 20), file('go.sum', 500)].join('');
    const details: GhPrDetails = { title: 't', body: '', author: 'a', baseRefName: 'main', headRefName: 'f', headRefOid: 's', files: [], commits: [] };
    const { notReviewed, prompt } = buildReviewPrompt({ repo: 'o/r', number: 1, title: 't', url: 'u' }, details, diff, 1500);
    expect(notReviewed).toEqual(['src/big_test.go', 'go.sum']);
    expect(prompt).toContain('diff --git a/src/core.go');
    const access = { baseRef: 'main', mergeBase: 'abc123' };
    const codex = buildReviewPrompt({ repo: 'o/r', number: 1, title: 't', url: 'u' }, details, diff, 1500, { agent: { ...access, git: 'shell' } });
    expect(codex.prompt).toContain('git diff abc123 HEAD -- <path>');
    expect(codex.prompt).toContain('## Repository access');
    // Claude Code has no shell: the prompt points at Brian's git tools and never at a git command.
    const claude = buildReviewPrompt({ repo: 'o/r', number: 1, title: 't', url: 'u' }, details, diff, 1500, { agent: { ...access, git: 'tools' } });
    expect(claude.prompt).toContain('the `repo_diff` tool with {"path": "<path>"}');
    expect(claude.prompt).toContain('`repo_log`, `repo_show` and `repo_blame`');
    expect(claude.prompt).not.toMatch(/git (diff|log|show|blame)/);
  });

  it('parses line-tied questions as inline comments of kind question', () => {
    const { draft } = parseReviewDraft(REVIEW, diffLineMap(repo.diff), ['src/pay.ts']);
    expect(draft.comments.map((c) => [c.kind, c.anchor, c.severity])).toEqual([
      ['finding', 'line', 'should fix'],
      ['question', 'line', null],
    ]);
  });

  it('passes --effort to claude when set', () => {
    const base = { account: {} as Account, secret: null, model: 'claude-opus-5-5', system: null, history: [], prompt: 'x', resumeSessionId: null };
    expect(claudeArgs({ ...base, effort: 'high' }, 'S')).toEqual(expect.arrayContaining(['--effort', 'high']));
    expect(claudeArgs(base, 'S')).not.toContain('--effort');
  });
});

describe('agent reviews', () => {
  it("reads related repos: the repo's own list, as read-only checkouts of their default branch, removed afterwards", async () => {
    const { repos, reviewer, fake } = setup();
    const own = repos.codeRepos.bySlug('o/r') ?? repos.codeRepos.create({ slug: 'o/r', localPath: repo.checkout, defaultBranch: 'main' });
    repos.codeRepos.create({ slug: 'o/billing-service', localPath: billing, defaultBranch: 'main' });
    repos.codeRepos.update(own.id, { related: ['o/billing-service'] });
    const r = await reviewer.start('o/r#7', { accountId: null, providerId: null, modelId: 'claude-opus-5-5' }).done;
    expect(r.status).toBe('done');
    const call = fake.calls[0]!;
    expect(call.prompt).toContain('## Related repositories (read-only, default branch)');
    expect(call.prompt).toMatch(/- o\/billing-service at `[^`]+` \(main [0-9a-f]{7}; listed as related to this repo\)/);
    expect(call.addDirs).toHaveLength(1);
    expect(call.sawRelated).toContain('pay(11)');
    expect(call.settingsAllow).toEqual([`Read(/${call.cwd}/**)`, `Read(/${call.addDirs![0]}/**)`]);
    expect(existsSync(call.addDirs![0]!)).toBe(false); // removed afterwards
    expect(repos.processes.logs(r.id).map((l) => l.text)).toContain('Related repos: o/billing-service (listed)');

    repos.settings.set('github_review_related', '0');
    await reviewer.start('o/r#7', { accountId: null, providerId: null, modelId: 'claude-opus-5-5' }).done;
    expect(fake.calls.at(-1)!.addDirs).toBeUndefined();
  });

  it('records full coverage: a diff in the prompt counts as read; a skipped file sends the agent back once', async () => {
    const inlined = setup();
    const r1 = await inlined.reviewer.start('o/r#7', { accountId: null, providerId: null, modelId: 'claude-opus-5-5' }).done;
    expect(r1.coverage).toEqual({ required: 1, read: 1, unread: [], inline: true, followUp: false });
    expect(inlined.fake.calls).toHaveLength(1);

    const fetched = setup();
    fetched.repos.settings.set('github_inline_diff_chars', '10'); // the diff isn't in the prompt: the agent must read src/pay.ts
    const r2 = await fetched.reviewer.start('o/r#7', { accountId: null, providerId: null, modelId: 'claude-opus-5-5' }).done;
    expect(fetched.fake.calls).toHaveLength(2);
    expect(fetched.fake.calls[1]!.prompt).toContain('## Files you have not read yet\n');
    expect(fetched.fake.calls[1]!.prompt).toContain('- src/pay.ts');
    expect(r2).toMatchObject({ status: 'done', coverage: { required: 1, read: 1, unread: [], inline: false, followUp: true } });
    const log = fetched.repos.processes.logs(r2.id).map((l) => l.text);
    expect(log).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^Coverage: read 0 of 1 .* sending the agent back for src\/pay\.ts/),
        'Coverage: read 1 of 1 source and test files',
      ]),
    );
  });

  it('reviews in a read-only checkout of the PR head, logs tool calls, drafts findings and questions, and cleans up', async () => {
    const { repos, reviewer, fake, usage, gitSessions, userDataDir } = setup();
    const r = await reviewer.start('o/r#7', { accountId: null, providerId: null, modelId: 'claude-opus-5-5' }).done;
    expect(r).toMatchObject({ status: 'done', mode: 'agent', modelId: 'claude-opus-5-5' });
    expect(r.draft!.event).toBe('REQUEST_CHANGES');
    expect(r.draft!.comments.map((c) => c.kind)).toEqual(['finding', 'question']);
    const call = fake.calls[0]!;
    // No shell at all: a Bash rule such as `Bash(git log:*)` would also allow `git log --output=<file>`.
    expect(call.tools).toEqual(REVIEW_AGENT_TOOLS);
    expect(call.tools).toEqual(['Read', 'Glob', 'Grep']);
    expect(call.allowedTools).toEqual(['Glob', 'Grep']);
    // Read only inside the checkout.
    expect(call.settingsAllow).toEqual([`Read(/${call.cwd}/**)`]);
    // Git through Brian's fixed-argument tools, bound to this checkout and its merge base, closed afterwards.
    expect(call.mcp!.tools).toEqual(REVIEW_GIT_TOOLS);
    expect(REVIEW_GIT_TOOLS).toEqual(['repo_diff', 'repo_log', 'repo_show', 'repo_blame']);
    expect(gitSessions).toEqual([
      { cwd: call.cwd, base: sh(repo.checkout, 'merge-base', 'origin/main', 'origin/feature').trim(), tools: REVIEW_GIT_TOOLS, closed: true },
    ]);
    expect(call.settingsDeny).toEqual(expect.arrayContaining(['Read(~/.aws/**)', 'Read(~/.config/gh/**)']));
    expect(call.effort).toBe('high');
    expect(call.sawLimits).toContain('Returns null when over MAX'); // a file outside the diff, from the checkout
    expect(call.cwd.startsWith(join(userDataDir, 'worktrees'))).toBe(true);
    expect(call.appendSystem).toContain('senior software engineer'); // the persona
    expect(call.prompt).toContain('## Repository access');
    expect(existsSync(call.cwd)).toBe(false); // worktree removed
    const note = repos.brainNotes.get(r.noteId!)!;
    expect(note.body.startsWith('## Summary')).toBe(true); // the text after the last tool call
    expect(note.body).not.toContain('Let me check');
    expect(usage).toEqual([0.05]);
    const log = repos.processes.logs(r.id).map((l) => `${l.level}: ${l.text}`);
    expect(log).toEqual(
      expect.arrayContaining([
        'tool: Read src/limits.ts',
        'agent: Let me check clamp.',
        'info: Agent finished after 1 tool call',
        'info: Draft review: request changes, 1 finding(s) and 1 question(s) as comments (2 inline, 0 file-level, 0 in the overall comment)',
      ]),
    );
    expect(log.some((l) => l.startsWith('info: Agent on Max A · claude-opus-5-5 · effort high'))).toBe(true);
  });

  it('moves to the next Claude account on a usage limit', async () => {
    const { reviewer, fake, repos } = setup();
    fake.limitFor.add('Max A');
    const r = await reviewer.start('o/r#7', { accountId: null, providerId: null, modelId: null }).done;
    expect(r).toMatchObject({ status: 'done', mode: 'agent', accountId: repos.accounts.list().find((a) => a.label === 'Max B')!.id });
    expect(fake.calls.map((c) => c.account)).toEqual(['Max A', 'Max B']);
  });

  it('falls back to a diff-only turn (with effort) for non-Claude choices, the Diff only setting, or without agent support', async () => {
    const s1 = setup();
    s1.repos.settings.set('github_review_mode', 'diff');
    s1.repos.settings.set('github_review_effort', 'max');
    const r1 = await s1.reviewer.start('o/r#7', { accountId: null, providerId: null, modelId: null }).done;
    expect(r1).toMatchObject({ status: 'done', mode: 'diff' });
    expect(s1.fake.calls).toHaveLength(0);
    expect(s1.echo.last!.effort).toBe('max');
    expect(s1.repos.processes.logs(r1.id).some((l) => l.text.includes('Review mode is "Diff only"'))).toBe(true);

    const s2 = setup({ withAgent: false });
    expect((await s2.reviewer.start('o/r#7', { accountId: null, providerId: null, modelId: null }).done).mode).toBe('diff');

    const s3 = setup();
    const r3 = await s3.reviewer.start('o/r#7', { accountId: null, providerId: 'openai', modelId: 'gpt-5' }).done;
    expect(s3.repos.processes.logs(r3.id).some((l) => l.text.includes("provider (openai) can't run Claude Code"))).toBe(true);
    expect(s3.fake.calls).toHaveLength(0);
  });
});
