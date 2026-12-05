import { join } from 'node:path';

/**
 * Claude Code permission rules for Brian's agents (reviews, validators, fix planners, coding agents).
 *
 * A bare `Read`, `Edit` or `Write` rule allows any path on the Mac. So those three are never passed
 * bare: each becomes one rule per folder the run works in (`Read(//<abs>/**)`).
 *
 * Reads outside those folders are refused by Claude Code itself (the setting
 * `blockReadsOutsideWorkingDirectories`, passed with every agent run): it covers Read, Grep and Glob,
 * and the read-only shell commands Claude Code runs without asking, such as `cat` and `head`. That
 * setting needs Claude Code 2.1.257; the deny rules below are what an older version is left with, and
 * they also close the secrets that can sit inside a working folder (`.env` files, Brian's own data).
 * Deny wins over allow. Rules with spaces (the data folder's path) go in `--settings`, never
 * `--allowedTools`.
 *
 * No rule here allows `cat`, `head`, `tail`, `wc` or `ls`: Claude Code runs them as read-only commands
 * anyway, and an allow rule for one would approve it for a path outside the working folders too.
 */

/** Credentials and logins under the home folder: never read or written by an agent. */
export const SECRET_HOME_DIRS = [
  '.ssh',
  '.aws',
  '.config/gh',
  '.config/gcloud',
  '.azure',
  '.terraform.d',
  '.claude',
  '.codex',
  '.gnupg',
  '.docker',
  '.kube',
  '.zsh_sessions',
];
const SECRET_HOME_FILES = ['.netrc', '.npmrc', '.git-credentials', '.pgpass', '.claude.json', '.vault-token', '.zsh_history', '.bash_history'];
/** Brian's own secrets in its data folder (isolated CLI logins, MCP tokens, the database with encrypted keys). */
const SECRET_DATA_DIRS = ['claude-accounts', 'codex-accounts', 'mcp-tokens'];
const SECRET_DATA_FILES = ['harness.db', 'harness.db-wal', 'harness.db-shm', '.reset-requested'];
/** Environment files, wherever they sit in a working folder. Not `.env.example` and the like, which hold no values. */
const ENV_FILES = ['.env', '.envrc', '.env.local', '.env.*.local', '.env.development', '.env.production', '.env.staging', '.env.test'];

const PATH_TOOLS = ['Read', 'Edit', 'Write'] as const;

/** An absolute folder as a Claude Code path rule (`//` = from the filesystem root). */
export function folderRule(tool: string, absDir: string): string {
  return `${tool}(/${absDir.replace(/\/+$/, '')}/**)`;
}

export function secretDenyRules(dataDir: string | null, dirs: string[] = []): string[] {
  const rules: string[] = [];
  for (const tool of PATH_TOOLS) {
    for (const d of SECRET_HOME_DIRS) rules.push(`${tool}(~/${d}/**)`);
    for (const f of SECRET_HOME_FILES) rules.push(`${tool}(~/${f})`);
    for (const d of dirs) for (const f of ENV_FILES) rules.push(`${tool}(/${d.replace(/\/+$/, '')}/**/${f})`);
    // A checkout's link to its clone, and any repository inside it: an agent that wrote one could point Brian's git at settings of its own.
    if (tool !== 'Read')
      for (const d of dirs.map((x) => x.replace(/\/+$/, '')))
        rules.push(`${tool}(/${d}/.git)`, `${tool}(/${d}/.git/**)`, `${tool}(/${d}/**/.git)`, `${tool}(/${d}/**/.git/**)`);
    if (dataDir) {
      for (const d of SECRET_DATA_DIRS) rules.push(folderRule(tool, join(dataDir, d)));
      for (const f of SECRET_DATA_FILES) rules.push(`${tool}(/${join(dataDir, f)})`);
    }
  }
  return rules;
}

/**
 * Splits a run's rules: bare Read/Edit/Write leave `--allowedTools` and come back scoped to `dirs`
 * (the working folder and any added folders) in the settings allow list, next to `extraAllow`.
 */
export function scopeAgentPermissions(input: { allowedTools: string[]; dirs: string[]; dataDir: string | null }): {
  allowedTools: string[];
  allow: string[];
  deny: string[];
} {
  const bare = new Set<string>(PATH_TOOLS);
  const scoped = input.allowedTools.filter((t) => bare.has(t));
  const allow = scoped.flatMap((tool) => input.dirs.map((d) => folderRule(tool, d)));
  return { allowedTools: input.allowedTools.filter((t) => !bare.has(t)), allow, deny: secretDenyRules(input.dataDir, input.dirs) };
}
