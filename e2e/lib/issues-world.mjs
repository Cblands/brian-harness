import { chmodSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { gitc } from './git.mjs';

/**
 * What the issue checks work in: a local git origin for acme/calc whose `add` subtracts (with a
 * test that says so) and a clone of it, the scripted GitHub of e2e/fakes/fake-gh.mjs with issues
 * in it, and the scripted Claude Code of e2e/fakes/fake-claude.mjs.
 *
 * `gh.world` and `claude.state` are the two states: edit, then save(). Both fakes write to their
 * file (created pull requests; the runs Brian started), so read() before looking.
 */
export function createIssuesWorld(root) {
  rmSync(root, { recursive: true, force: true });
  // Named like the repo, so the checkout's origin passes for a clone of acme/calc when it is chosen in Settings.
  const origin = join(root, 'acme', 'calc.git');
  const seed = join(root, 'seed');
  const checkout = join(root, 'checkout');
  mkdirSync(origin, { recursive: true });
  mkdirSync(seed, { recursive: true });
  gitc(origin, 'init', '--bare', '-q');
  gitc(seed, 'init', '-q');
  writeFileSync(join(seed, 'calc.sh'), 'add() { echo $(( $1 - $2 )); }\n');
  writeFileSync(join(seed, 'test.sh'), '. ./calc.sh\n[ "$(add 2 3)" = 5 ] || { echo "add 2 3 gave $(add 2 3), expected 5"; exit 1; }\necho ok\n');
  gitc(seed, 'add', '.');
  gitc(seed, 'commit', '-qm', 'calc');
  gitc(seed, 'remote', 'add', 'origin', origin);
  gitc(seed, 'push', '-q', 'origin', 'main');
  gitc(root, 'clone', '-q', origin, checkout);
  gitc(checkout, 'config', 'user.name', 'Me');
  gitc(checkout, 'config', 'user.email', 'me@example.com');

  const iso = (t) => new Date(t).toISOString();
  const T = Date.now();
  const issue = (number, title, over = {}) => ({
    repo: 'acme/calc',
    number,
    title,
    body: '',
    state: 'OPEN',
    url: `https://github.com/acme/calc/issues/${number}`,
    author: { login: 'erin' },
    labels: [],
    assignees: [{ login: 'me' }],
    comments: [],
    createdAt: iso(T - 86_400_000),
    updatedAt: iso(T - number * 60_000),
    ...over,
  });
  const file = (path, value) => {
    const state = { path, value };
    const save = () => writeFileSync(path, JSON.stringify(state.value));
    save();
    return { ...state, save, read: () => Object.assign(state.value, JSON.parse(readFileSync(path, 'utf8'))) };
  };
  const gh = file(join(root, 'fake-gh.json'), { login: 'me', teams: [], members: {}, requested: [], prs: [], activity: {}, issues: [] });
  const claude = file(join(root, 'fake-claude.json'), { scripts: [], calls: [] });
  // The launcher names the state file; with no extension it is CommonJS, where import() is allowed.
  const bin = join(root, 'claude');
  writeFileSync(
    bin,
    `#!/usr/bin/env node\nglobalThis.FAKE_CLAUDE_STATE = ${JSON.stringify(claude.path)};\nimport(${JSON.stringify(resolve('e2e/fakes/fake-claude.mjs'))});\n`,
  );
  chmodSync(bin, 0o755);

  return {
    root,
    origin,
    checkout,
    issue,
    gh: { world: gh.value, save: gh.save, read: gh.read },
    claude: { state: claude.value, save: claude.save, read: claude.read },
    branches: () => gitc(origin, 'branch', '--format=%(refname:short)').trim().split('\n').sort(),
    env: { BRIAN_GH_BIN: resolve('e2e/fakes/fake-gh.mjs'), BRIAN_FAKE_GH_STATE: gh.path, BRIAN_CLAUDE_BIN: bin },
  };
}

/** A planner's answer in the format Brian asks for. */
export function planText(plan) {
  return [
    '**What the issue asks**: see the block.',
    '',
    '```brian-issue-plan',
    JSON.stringify({ doable: true, summary: '', files: [], tests: '', question: null, ...plan }),
    '```',
  ].join('\n');
}
