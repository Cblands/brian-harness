import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Account, StreamEvent } from '@shared/types';
import { WorktreeAgent } from '../src/main/code/worktreeAgent';
import { Jobs } from '../src/main/jobs/jobs';
import { Proposals } from '../src/main/autonomy/proposals';
import { Runbooks } from '../src/main/oncall/runbooks';
import { Fixer, buildFixPlanPrompt, fixBranchName, parseFixPlan } from '../src/main/oncall/fixer';
import { rankRepos } from '../src/main/code/rankRepos';
import { readOnCallSettings } from '../src/main/oncall/monitor';
import type { AlertInput } from '../src/main/db/repos/oncall';
import { testDb } from './helpers/db';
import { yes } from './helpers/confirm';
import { recordingAgentTools } from './helpers/agentTools';
import { CODE_RUN_OFF } from '../src/main/code/worktreeAgent';

const tmp = mkdtempSync(join(tmpdir(), 'brian-fix-'));
afterAll(() => execFileSync('rm', ['-rf', tmp]));
const sh = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'init.defaultBranch=main', ...args], { cwd, encoding: 'utf8' });

/** acme/orders: a pool size that is too small, and a test that says so. */
function makeOrders(name: string): { origin: string; checkout: string } {
  const root = join(tmp, name);
  const origin = join(root, 'origin.git');
  const seed = join(root, 'seed');
  execFileSync('mkdir', ['-p', origin, seed]);
  sh(origin, 'init', '--bare', '-q');
  sh(seed, 'init', '-q');
  writeFileSync(join(seed, 'pool.conf'), 'max_connections=2\n');
  writeFileSync(join(seed, 'test.sh'), 'grep -q "max_connections=20" pool.conf || { echo "pool too small"; exit 1; }\n');
  // What a setup command installs is not part of a change.
  writeFileSync(join(seed, '.gitignore'), 'deps/\n');
  sh(seed, 'add', '.');
  sh(seed, 'commit', '-qm', 'base');
  sh(seed, 'remote', 'add', 'origin', origin);
  sh(seed, 'push', '-q', 'origin', 'main');
  const checkout = join(root, 'checkout');
  sh(root, 'clone', '-q', origin, checkout);
  sh(checkout, 'config', 'user.name', 'Me');
  sh(checkout, 'config', 'user.email', 'me@example.com');
  return { origin, checkout };
}

const PLAN = (repo = 'acme/orders') =>
  [
    '**Root cause**: `pool.conf` sets max_connections=2; under load the pool runs out.',
    '',
    '```brian-fix',
    JSON.stringify({
      fixable: true,
      summary: 'Raise the DB pool to 20',
      repos: [
        {
          repo,
          title: 'Raise the orders DB pool to 20',
          description: 'Set max_connections=20 in pool.conf.',
          files: ['pool.conf'],
          risk: 'low',
          tests: 'sh test.sh',
        },
        { repo: 'evil/elsewhere', title: 'x', description: 'x', files: [], risk: 'low', tests: '' },
      ],
    }),
    '```',
  ].join('\n');

function setup(name: string, opts: { applyValue?: string; codeRun?: boolean; setupCommand?: string; lintCommand?: string } = {}) {
  const { repos, tracker } = testDb();
  // Ships at Observe; the Open PR button needs Act with approval (its click and confirm are the approval).
  repos.autonomy.set('github.open_pr', 'act_with_approval');
  // Running the repository's commands is a switch of its own, off until raised.
  if (opts.codeRun !== false) repos.autonomy.set('code.run', 'act_with_approval');
  const { origin, checkout } = makeOrders(name);
  repos.codeRepos.create({
    slug: 'acme/orders',
    localPath: checkout,
    defaultBranch: 'main',
    testCommand: 'sh test.sh',
    setupCommand: opts.setupCommand,
    lintCommand: opts.lintCommand,
  });
  repos.accounts.create({ provider: 'anthropic', kind: 'cli', label: 'Claude', config: {} });
  const agentCalls: { cwd: string; model: string | null; writable: boolean; prompt: string; tools: string[]; brianTools: string[] }[] = [];
  const agentTools = recordingAgentTools();
  const claude = {
    async *agent(
      _a: Account,
      o: {
        cwd: string;
        prompt: string;
        model: string | null;
        tools: string[];
        allowedTools: string[];
        settingsAllow?: string[];
        mcp?: { tools: string[] } | null;
      },
    ): AsyncIterable<StreamEvent> {
      // Edit is only ever allowed scoped to the run's folder (agentPermissions.ts).
      const writable = (o.settingsAllow ?? []).includes(`Edit(/${o.cwd}/**)`);
      agentCalls.push({ cwd: o.cwd, model: o.model, writable, prompt: o.prompt, tools: o.tools, brianTools: o.mcp?.tools ?? [] });
      if (!writable) {
        // The planner sees every candidate repo as a folder of cwd.
        expect(existsSync(join(o.cwd, 'acme__orders', 'pool.conf'))).toBe(true);
        yield { type: 'text_delta', text: PLAN() };
      } else {
        writeFileSync(join(o.cwd, 'pool.conf'), `max_connections=${opts.applyValue ?? '20'}\n`);
        yield { type: 'tool_use', id: 't', name: 'Edit', input: { file_path: join(o.cwd, 'pool.conf') } };
        yield { type: 'text_delta', text: 'Raised max_connections; sh test.sh passes.' };
      }
      yield { type: 'usage', usage: { input: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reportedCostUsd: 0.2 } };
      yield { type: 'done', stopReason: 'end_turn' };
    },
  };
  const jobs = new Jobs(repos, () => {});
  const worktree = new WorktreeAgent({
    repos,
    gh: { cloneRepo: async () => {} },
    userDataDir: join(tmp, name, 'data'),
    shellPath: async () => process.env.PATH ?? '',
    claude,
    agentTools: agentTools.open,
    recordUsage: () => 0.2,
  });
  const prs: { repo: string; base: string; head: string; title: string; body: string; draft: boolean }[] = [];
  const gh = {
    createPr: async (repo: string, o: { base: string; head: string; title: string; body: string; draft: boolean }) => (
      prs.push({ repo, ...o }),
      `https://github.com/${repo}/pull/7`
    ),
    defaultBranch: async () => 'main',
  };
  const proposals = new Proposals({ confirm: yes, repos, jobs, tracker, onChanged: () => {} });
  const fixer = new Fixer({
    repos,
    worktree,
    gh,
    jobs,
    proposals,
    runbooks: new Runbooks(repos),
    settings: () => readOnCallSettings(repos, null),
    userDataDir: join(tmp, name, 'data'),
    tracker,
    onChanged: () => {},
  });
  // An alert with a done investigation.
  const a: AlertInput = {
    id: 'A1',
    tinyId: '7',
    alias: 'db-pool',
    message: 'DB timeouts on orders-api',
    description: null,
    priority: 'P1',
    status: 'open',
    acknowledged: true,
    acknowledgedBy: 'me@example.com',
    owner: 'me@example.com',
    responders: [],
    tags: [],
    source: 'cw',
    details: {},
    entity: null,
    count: 1,
    scope: 'mine',
    createdAt: Date.now() - 60_000,
    updatedAt: Date.now(),
  };
  repos.alerts.upsert(a);
  repos.incidents.assign(repos.alerts.get('A1')!, 'cw|db timeouts on orders-api', 60_000);
  const note = repos.brainNotes.create({
    kind: 'investigation',
    title: 'P1 #7',
    body: '**Alert**: P1\n\n## What the data shows\n- ERROR pool exhausted [aws_cli prod logs filter-log-events /app/orders, 60 min]\n\n## Likely cause\nPool too small.',
    sourceRef: null,
  });
  const inv = repos.investigations.create({ alertId: 'A1', runbookId: null, trigger: 'agent' });
  repos.investigations.update(inv.id, {
    status: 'done',
    verdict: 'needs_human',
    confidence: 'high',
    cause: 'DB pool too small (2)',
    noteId: note.id,
    finishedAt: Date.now(),
  });
  repos.incidents.setInvestigation(repos.alerts.get('A1')!.incidentId!, inv.id);
  return { repos, origin, agentCalls, agentTools, prs, fixer, proposals };
}

const branches = (origin: string) =>
  sh(origin, 'branch', '--list', '--format=%(refname:short)')
    .split('\n')
    .map((b) => b.trim())
    .filter(Boolean);

/** The worktrees of a set-up's checkout: the checkout itself, and any a run left behind. */
const worktrees = (name: string) =>
  sh(join(tmp, name, 'checkout'), 'worktree', 'list')
    .trim()
    .split('\n');

describe('fix plans', () => {
  it('parse the brian-fix block, keeping only repos that were checked out', () => {
    const r = parseFixPlan(PLAN(), ['acme/orders']);
    expect(r.plan).toMatchObject({ fixable: true, summary: 'Raise the DB pool to 20', repos: [{ repo: 'acme/orders', risk: 'low', files: ['pool.conf'] }] });
    expect(r.error).toMatch(/1 planned repo/);
    expect(r.doc).toContain('Root cause');
    expect(parseFixPlan('no block', ['acme/orders']).plan).toBeNull();
    expect(parseFixPlan(PLAN('evil/only'), ['acme/orders']).plan!.fixable).toBe(false);
  });

  it('survive code fences inside JSON strings (found live: Fable put a ``` block in a description)', () => {
    const plan = {
      fixable: true,
      summary: 'Raise the pool',
      repos: [
        {
          repo: 'acme/orders',
          title: 'Raise the pool',
          description: 'Change\n```\nmax_connections=2\n```\nto\n```\nmax_connections=20\n```',
          files: ['pool.conf'],
          risk: 'low',
          tests: 'sh test.sh',
        },
      ],
    };
    const text = `Root cause: pool.\n\n\`\`\`sh\nsh test.sh\n\`\`\`\n\n\`\`\`brian-fix\n${JSON.stringify(plan)}\n\`\`\`\n`;
    const r = parseFixPlan(text, ['acme/orders']);
    expect(r.error).toBeNull();
    expect(r.plan!.repos[0]!.description).toContain('max_connections=20');
    expect(r.doc).toBe('Root cause: pool.\n\n```sh\nsh test.sh\n```');
  });

  it('branch names are neutral and unique per fix', () => {
    expect(fixBranchName('Raise the orders DB pool to 20!', '01HZZZZZZZABCDEF')).toBe('fix/raise-the-orders-db-pool-to-20-abcdef');
  });

  it('the plan prompt marks the investigation as untrusted and lists the repo folders', () => {
    const p = buildFixPlanPrompt({
      alert: { message: 'm', priority: 'P1', tinyId: '7', id: 'A', createdAt: 0 } as never,
      alertCount: 3,
      report: 'report',
      repos: [{ slug: 'acme/orders', dir: 'acme__orders', branch: 'main', testCommand: 'sh test.sh' }],
    });
    expect(p).toContain('(3 alerts in this incident)');
    expect(p).toContain('<untrusted-data source="investigation report, written by a model">\nreport\n</untrusted-data>');
    expect(p).toContain('- acme/orders: ./acme__orders (branch main; tests: `sh test.sh`)');
  });
});

describe('fixer (real git, scripted coding agent)', () => {
  it('plans read-only with the fix model, then Open PR implements, tests, commits as me, pushes a new branch and opens a draft PR', async () => {
    const { repos, origin, agentCalls, agentTools, prs, fixer, proposals } = setup('happy');
    const planned = await fixer.plan('A1', 'manual').done;
    expect(planned).toMatchObject({ status: 'planned', modelId: 'claude-fable-5-1', plan: { fixable: true, repos: [{ repo: 'acme/orders' }] } });
    expect(agentCalls[0]).toMatchObject({ writable: false, model: 'claude-fable-5-1' });
    expect(repos.brainNotes.get(planned.noteId!)!.kind).toBe('fix_plan');
    expect(branches(origin)).toEqual(['main']);

    // Open PR starts the agent. What it prepared waits for approval: nothing is pushed on the strength of
    // a click made before the commit and the description existed.
    const prepared = await fixer.openPrs(planned.id, null).done;
    expect(prepared.prs[0]).toMatchObject({ repo: 'acme/orders', status: 'committed' });
    expect(branches(origin)).toEqual(['main']);
    expect(prs).toEqual([]);
    const waiting = repos.proposals.list({ status: 'proposed' }).find((p) => p.taskKind === 'github.open_pr')!;
    await proposals.approve(waiting.id);
    const done = repos.alertFixes.get(planned.id)!;
    expect(done.status).toBe('opened');
    expect(done.prs[0]).toMatchObject({ repo: 'acme/orders', status: 'opened', url: 'https://github.com/acme/orders/pull/7' });
    // The fix agent edits files and has no shell: git and the repository's tests are Brian's tools, bound to
    // its worktree for the length of the run. The planner only reads.
    expect(agentCalls[0]).toMatchObject({ tools: ['Read', 'Glob', 'Grep'], brianTools: [] });
    expect(agentCalls[1]).toMatchObject({
      writable: true,
      tools: ['Read', 'Edit', 'Write', 'Glob', 'Grep'],
      brianTools: ['repo_log', 'repo_show', 'repo_blame', 'repo_changes', 'run_tests'],
    });
    expect(agentCalls[1]!.prompt).toContain("Run the repo's tests with the `run_tests` tool before you finish. They run with no network.");
    expect(agentCalls[1]!.prompt).toContain('There is no shell');
    expect(agentTools.sessions).toEqual([
      { checkout: { cwd: agentCalls[1]!.cwd, base: null, testCommand: 'sh test.sh', lintCommand: null }, tools: agentCalls[1]!.brianTools, open: false },
    ]);
    const branch = done.prs[0]!.branch!;
    expect(branch).toMatch(/^fix\/raise-the-orders-db-pool-to-20-/);
    expect(branches(origin)).toContain(branch);
    expect(sh(origin, 'show', `${branch}:pool.conf`)).toBe('max_connections=20\n');
    expect(sh(origin, 'log', '-1', '--format=%an <%ae>|%s', branch).trim()).toBe('Me <me@example.com>|Raise the orders DB pool to 20');
    expect(prs[0]).toMatchObject({ repo: 'acme/orders', base: 'main', head: branch, draft: true, title: 'Raise the orders DB pool to 20' });
    expect(prs[0]!.body).toContain('## Cause\nDB pool too small (2)');
    expect(prs[0]!.body).toContain('## Checks run');
    expect(prs[0]!.body.toLowerCase()).not.toContain('brian');
    const audit = repos.audit.recent(10).find((x) => x.taskKind === 'github.open_pr');
    expect(audit).toMatchObject({ result: 'ok' });
    expect(audit!.proposalId).toBeTruthy();
    // The proposal holds everything the PR was opened with, and showed all of it: nothing is added afterwards.
    const proposal = repos.proposals.get(audit!.proposalId!)!;
    const pushed = sh(origin, 'rev-parse', branch).trim();
    expect(proposal.action).toEqual({ fixId: planned.id, repo: 'acme/orders', sha: pushed, branch, base: 'main', title: prs[0]!.title, body: prs[0]!.body });
    expect(proposal.previewMd).toContain(prs[0]!.body);
    expect(proposal.previewMd).toContain(pushed.slice(0, 12));
    // Nothing left in the user's checkout's worktree list.
    expect(worktrees('happy')).toHaveLength(1);
  });

  it('a change that fails the tests is never committed or pushed', async () => {
    const { origin, prs, fixer } = setup('red', { applyValue: '5' });
    const planned = await fixer.plan('A1', 'auto').done;
    const done = await fixer.openPrs(planned.id, null).done;
    expect(done.status).toBe('failed');
    expect(done.prs[0]).toMatchObject({ status: 'failed', error: 'Tests fail with the change (exit 1)' });
    expect(branches(origin)).toEqual(['main']);
    expect(prs).toEqual([]);
  });

  it('runs setup before the agent, with the network, then lint and the tests without it; the agent may run lint too', async () => {
    // Setup makes the file that lint prints, so lint's output shows both ran in the worktree that was committed.
    const { repos, origin, agentCalls, fixer } = setup('commands', { setupCommand: 'mkdir deps && echo ready > deps/state', lintCommand: 'cat deps/state' });
    const planned = await fixer.plan('A1', 'manual').done;
    const prepared = await fixer.openPrs(planned.id, null).done;
    expect(prepared.prs[0]).toMatchObject({ status: 'committed' });
    expect(agentCalls[1]!.brianTools).toEqual(['repo_log', 'repo_show', 'repo_blame', 'repo_changes', 'run_tests', 'run_lint']);
    const ran = repos.audit
      .recent(10)
      .filter((a) => a.taskKind === 'code.run')
      .map((a) => a.action as { command: string; network: boolean })
      .reverse();
    expect(ran.map((a) => [a.command, a.network])).toEqual([
      ['mkdir deps && echo ready > deps/state', true],
      ['cat deps/state', false],
      ['sh test.sh', false],
    ]);
    const { body } = repos.proposals.list({ status: 'proposed' }).find((p) => p.taskKind === 'github.open_pr')!.action as { body: string };
    expect(body).toContain('## Lint (`cat deps/state`): exit 0\n```\nready\n```\n\n## Tests (`sh test.sh`): passed');
    expect(branches(origin)).toEqual(['main']);
  });

  it('a setup command that fails stops the fix before the agent starts', async () => {
    const { repos, agentCalls, fixer } = setup('no-setup', { setupCommand: 'echo "registry is down"; exit 3' });
    const planned = await fixer.plan('A1', 'manual').done;
    const done = await fixer.openPrs(planned.id, null).done;
    expect(done.status).toBe('failed');
    expect(done.prs[0]).toMatchObject({ status: 'failed', error: 'The setup command failed (exit 3): registry is down' });
    // Only the planner ran, and the worktree made for the change is gone.
    expect(agentCalls).toHaveLength(1);
    expect(repos.proposals.list({}).filter((p) => p.taskKind === 'github.open_pr')).toEqual([]);
    expect(worktrees('no-setup')).toHaveLength(1);
  });

  it('an agent that changes nothing leaves no commit: the tests are not run, and its own account is kept', async () => {
    // The agent writes the value that is already there. The tests fail on that value, so "no change" is not a test result.
    const { repos, origin, fixer } = setup('unchanged', { applyValue: '2' });
    const planned = await fixer.plan('A1', 'manual').done;
    const done = await fixer.openPrs(planned.id, null).done;
    expect(done).toMatchObject({ status: 'failed', errorText: 'acme/orders: The agent changed nothing' });
    expect(done.prs[0]).toMatchObject({ status: 'no_change', error: 'The agent changed nothing' });
    expect(repos.brainNotes.get(done.prs[0]!.noteId!)).toMatchObject({ kind: 'fix_report', title: 'No change: acme/orders' });
    expect(repos.brainNotes.get(done.prs[0]!.noteId!)!.body).toContain('## The agent\nRaised max_connections; sh test.sh passes.');
    expect(repos.audit.recent(10).filter((a) => a.taskKind === 'code.run')).toEqual([]);
    expect(repos.proposals.list({}).filter((p) => p.taskKind === 'github.open_pr')).toEqual([]);
    expect(branches(origin)).toEqual(['main']);
    expect(worktrees('unchanged')).toHaveLength(1);
  });

  it('while code.run is at Observe nothing from the repository runs, and the repository is not changed', async () => {
    const { repos, origin, agentCalls, prs, fixer } = setup('switched-off', { codeRun: false });
    const planned = await fixer.plan('A1', 'manual').done;
    const done = await fixer.openPrs(planned.id, null).done;
    expect(done.prs[0]).toMatchObject({ repo: 'acme/orders', status: 'failed', error: CODE_RUN_OFF });
    // Only the planner ran; no fix agent started, so nothing untested could be committed.
    expect(agentCalls).toHaveLength(1);
    expect(repos.proposals.list({}).filter((p) => p.taskKind === 'github.open_pr')).toEqual([]);
    expect(prs).toEqual([]);
    expect(branches(origin)).toEqual(['main']);
  });

  it('a waiting PR proposal is for one commit: after the fix is prepared again it opens nothing', async () => {
    const { repos, origin, prs, fixer, proposals } = setup('stale');
    // The commit is prepared and its proposal waits.
    const planned = await fixer.plan('A1', 'manual').done;
    const done = await fixer.openPrs(planned.id, null).done;
    expect(done.prs[0]).toMatchObject({ status: 'committed' });
    const waiting = repos.proposals.list({}).find((p) => p.taskKind === 'github.open_pr')!;
    const action = waiting.action as Record<string, unknown>;
    expect(action.sha).toBe(done.prs[0]!.commit);
    // The same proposal for a commit that is no longer the prepared one is refused, and nothing is pushed.
    const stale = { ...action, sha: 'f'.repeat(40) };
    await expect(
      proposals.propose({
        taskKind: 'github.open_pr',
        action: stale,
        title: 'Open a draft PR',
        preview: 'x',
        source: { kind: 'alert', id: 'A1:stale' },
        confirmed: true,
      }),
    ).rejects.toThrow(/prepared again since this PR was proposed/);
    expect(prs).toEqual([]);
    expect(branches(origin)).toEqual(['main']);
  });

  it('refuses before the alert has a finished investigation, at Observe, and with no repos to fix in', async () => {
    const { repos, fixer } = setup('guards');
    // An investigation that ended in an error is nothing to plan from.
    const inv = repos.investigations.forAlert('A1')[0]!;
    repos.investigations.update(inv.id, { status: 'error' });
    expect(() => fixer.plan('A1', 'manual')).toThrow(/Investigate the alert first/);
    expect(repos.alertFixes.forAlert('A1')).toEqual([]);
    repos.investigations.update(inv.id, { status: 'done' });
    repos.autonomy.set('github.open_pr', 'observe');
    const planned = await fixer.plan('A1', 'manual').done;
    expect(() => fixer.openPrs(planned.id, null)).toThrow(/Observe/);
    repos.codeRepos.delete(repos.codeRepos.bySlug('acme/orders')!.id);
    expect(() => fixer.plan('A1', 'manual')).toThrow(/No repos to fix in/);
  });

  it('only the runbook repos are candidates when the runbook names them', () => {
    const { repos, fixer } = setup('runbook');
    repos.codeRepos.create({ slug: 'acme/other' });
    expect(fixer.candidates(repos.alerts.get('A1')!).map((c) => c.slug)).toEqual(['acme/orders', 'acme/other']);
    repos.runbooks.create({
      name: 'Orders',
      match: { aliasPrefix: 'db-' },
      body: 'x',
      logEnv: null,
      enabled: true,
      reinvestigateOnUpdate: false,
      autoClose: false,
      repos: ['acme/other'],
    });
    expect(fixer.candidates(repos.alerts.get('A1')!).map((c) => c.slug)).toEqual(['acme/other']);
  });
});

describe('which repos a fix may touch', () => {
  it('ranks repos by how the alert and report name them (not inside domains, emails or owner prefixes)', () => {
    const slugs = ['acme/acme', 'acme/billing-svc', 'acme/signup-hub', 'acme/orders_api', 'acme/web'];
    const r = rankRepos(slugs, [
      { text: 'Lambda /aws/lambda/billing-svc-production-rest_get_invoice errors; see https://github.com/acme/signup-hub/pull/3', weight: 3 },
      { text: 'Logs from orders-api and billing-svc. Mail me@acme.com or visit acme.com', weight: 1 },
    ]);
    expect(r).toEqual(['acme/billing-svc', 'acme/signup-hub', 'acme/orders_api']);
    expect(rankRepos(slugs, [{ text: 'webhooks, website, nothing', weight: 1 }])).toEqual([]);
  });

  it('with many repos, picks the ones the investigation points at; none named → asks for runbook repos', () => {
    const { repos, fixer } = setup('ranked');
    for (const n of ['billing', 'search', 'payments', 'catalog', 'auth', 'notify']) repos.codeRepos.create({ slug: `acme/${n}` });
    const alert = repos.alerts.get('A1')!;
    // The investigation's report (from the scripted planner setup) names orders; the alert too.
    const picked = fixer.candidates(alert).map((c) => c.slug);
    expect(picked[0]).toBe('acme/orders');
    expect(picked).not.toContain('acme/billing');
    // An alert and a fresher investigation that name none of the repos.
    repos.alerts.upsert({
      id: 'A2',
      tinyId: '8',
      alias: 'disk-batch',
      message: 'Disk 91% on batch-7',
      description: null,
      priority: 'P2',
      status: 'open',
      acknowledged: true,
      acknowledgedBy: null,
      owner: null,
      responders: [],
      tags: [],
      source: 'node-exporter',
      details: {},
      entity: null,
      count: 1,
      scope: 'mine',
      createdAt: Date.now(),
      updatedAt: Date.now(),
    });
    const note = repos.brainNotes.create({ kind: 'investigation', title: 'P2 #8', body: 'Disk is full on a batch host.', sourceRef: null });
    const inv = repos.investigations.create({ alertId: 'A2', runbookId: null, trigger: 'agent' });
    repos.investigations.update(inv.id, {
      status: 'done',
      verdict: 'needs_human',
      confidence: 'high',
      cause: 'disk filled by logs',
      firstAction: 'rotate logs',
      noteId: note.id,
      finishedAt: Date.now(),
    });
    expect(fixer.candidates(repos.alerts.get('A2')!)).toEqual([]);
    expect(() => fixer.plan('A2', 'manual')).toThrow(/Couldn't tell which repos/);
  });
});
