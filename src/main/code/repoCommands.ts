import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { GhClient } from '../github/client';

/**
 * Suggested test, lint and setup commands for a repo, read from its manifest files. They are only
 * suggestions: pipelines and fixes run these commands on this Mac, so Settings › Repos applies them
 * only when the user clicks.
 */
export interface CommandSuggestion {
  testCommand: string | null;
  lintCommand: string | null;
  setupCommand: string | null;
  /** The files the suggestion came from. */
  from: string[];
}

export interface RepoFiles {
  /** Names in the repo's root folder. */
  list(): Promise<string[]>;
  read(name: string): Promise<string | null>;
}

const NPM_NO_TEST = /no test specified/;

export async function suggestCommands(files: RepoFiles): Promise<CommandSuggestion> {
  const names = new Set(await files.list());
  const out: CommandSuggestion = { testCommand: null, lintCommand: null, setupCommand: null, from: [] };
  const take = (key: 'testCommand' | 'lintCommand' | 'setupCommand', cmd: string | null, file: string) => {
    if (!cmd || out[key]) return;
    out[key] = cmd;
    if (!out.from.includes(file)) out.from.push(file);
  };

  if (names.has('package.json')) {
    let scripts: Record<string, string> = {};
    try {
      scripts = (JSON.parse((await files.read('package.json')) ?? '{}') as { scripts?: Record<string, string> }).scripts ?? {};
    } catch {
      /* not JSON: no suggestion from it */
    }
    const pm = names.has('pnpm-lock.yaml') ? 'pnpm' : names.has('yarn.lock') ? 'yarn' : names.has('bun.lockb') || names.has('bun.lock') ? 'bun' : 'npm';
    const setup = {
      pnpm: 'pnpm install --frozen-lockfile',
      yarn: 'yarn install --frozen-lockfile',
      bun: 'bun install --frozen-lockfile',
      npm: names.has('package-lock.json') ? 'npm ci' : 'npm install',
    }[pm];
    if (scripts.test && !NPM_NO_TEST.test(scripts.test)) take('testCommand', `${pm} test`, 'package.json');
    if (scripts.lint) take('lintCommand', pm === 'npm' ? 'npm run lint' : `${pm} lint`, 'package.json');
    take('setupCommand', setup, 'package.json');
  }
  if (names.has('Makefile')) {
    const mk = (await files.read('Makefile')) ?? '';
    if (/^test:/m.test(mk)) take('testCommand', 'make test', 'Makefile');
    if (/^lint:/m.test(mk)) take('lintCommand', 'make lint', 'Makefile');
  }
  if (names.has('go.mod')) {
    take('testCommand', 'go test ./...', 'go.mod');
    take('lintCommand', 'go vet ./...', 'go.mod');
  }
  if (names.has('Cargo.toml')) {
    take('testCommand', 'cargo test', 'Cargo.toml');
    take('lintCommand', 'cargo clippy', 'Cargo.toml');
  }
  if (names.has('pyproject.toml')) {
    const py = (await files.read('pyproject.toml')) ?? '';
    if (/pytest/.test(py)) take('testCommand', names.has('uv.lock') ? 'uv run pytest' : 'pytest', 'pyproject.toml');
    if (/\bruff\b/.test(py)) take('lintCommand', names.has('uv.lock') ? 'uv run ruff check .' : 'ruff check .', 'pyproject.toml');
    take('setupCommand', names.has('uv.lock') ? 'uv sync' : names.has('poetry.lock') ? 'poetry install' : null, 'pyproject.toml');
  }
  return out;
}

/** A local checkout's root. */
export function localFiles(dir: string): RepoFiles {
  return {
    list: async () => (existsSync(dir) ? readdirSync(dir) : []),
    read: async (name) => {
      try {
        return readFileSync(join(dir, name), 'utf8');
      } catch {
        return null;
      }
    },
  };
}

/** The default branch's root on GitHub (one listing call, then one call per manifest read). */
export function githubFiles(gh: Pick<GhClient, 'fileText' | 'rootNames'>, slug: string): RepoFiles {
  return { list: () => gh.rootNames(slug), read: (name) => gh.fileText(slug, name) };
}
