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
  const gh = stateFile(join(root, 'fake-gh.json'), { login: 'me', teams: [], members: {}, requested: [], prs: [], activity: {}, issues: [] });
  const claude = installFakeClaude(root);

  return {
    root,
    origin,
    checkout,
    issue,
    gh: { world: gh.value, save: gh.save, read: gh.read },
    claude,
    branches: () => gitc(origin, 'branch', '--format=%(refname:short)').trim().split('\n').sort(),
    env: { BRIAN_GH_BIN: resolve('e2e/fakes/fake-gh.mjs'), BRIAN_FAKE_GH_STATE: gh.path, ...claude.env },
  };
}

/** A JSON state file one of the fakes answers from: `value` is edited and saved here, and read() takes in what the fake wrote. */
function stateFile(path, value) {
  const save = () => writeFileSync(path, JSON.stringify(value));
  save();
  return { path, value, save, read: () => Object.assign(value, JSON.parse(readFileSync(path, 'utf8'))) };
}

/**
 * Puts the scripted Claude Code (e2e/fakes/fake-claude.mjs) in `root`: its state file, and a
 * launcher that names it. `state.scripts` says what a run answers; `read().calls` is what ran.
 * Start the app with `env` for agents to run on it.
 */
export function installFakeClaude(root) {
  mkdirSync(root, { recursive: true });
  const file = stateFile(join(root, 'fake-claude.json'), { scripts: [], calls: [] });
  // The launcher names the state file: an agent run's environment is a short allow-list, so a variable would not arrive.
  const bin = join(root, 'claude');
  writeFileSync(
    bin,
    `#!/usr/bin/env node\nglobalThis.FAKE_CLAUDE_STATE = ${JSON.stringify(file.path)};\nimport(${JSON.stringify(resolve('e2e/fakes/fake-claude.mjs'))});\n`,
  );
  chmodSync(bin, 0o755);
  return { state: file.value, save: file.save, read: file.read, env: { BRIAN_CLAUDE_BIN: bin } };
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
