import { join } from 'node:path';

/**
 * Claude Code permission rules for Brian's agents (reviews, validators, fix planners, coding agents).
 *
 * Claude Code checks the paths shell commands touch against its working folders, but a bare `Read`,
 * `Edit` or `Write` rule allows any path on the Mac. So those three are never passed bare: each becomes
 * one rule per folder the run works in (`Read(//<abs>/**)`), and credentials are denied outright (deny
 * wins over allow, and Read rules also cover Grep and Glob). Rules with spaces (the data folder's
 * path) go in `--settings`, never `--allowedTools`.
 */

/** Read-only shell commands reviews may run. Not sed (`w` writes files), rg (`--pre` runs programs) or find (`-exec`). */
export const READ_ONLY_SHELL = ['cat', 'head', 'tail', 'wc', 'ls'] as const;
export const READ_ONLY_SHELL_RULES = READ_ONLY_SHELL.map((c) => `Bash(${c}:*)`);

/** Credentials and logins under the home folder: never read or written by an agent. */
export const SECRET_HOME_DIRS = ['.ssh', '.aws', '.config/gh', '.claude', '.codex', '.gnupg', '.docker', '.kube'];
export const SECRET_HOME_FILES = ['.netrc', '.npmrc', '.git-credentials', '.pgpass', '.claude.json'];
/** Brian's own secrets in its data folder (isolated CLI logins, MCP tokens, the database with encrypted keys). */
const SECRET_DATA_DIRS = ['claude-accounts', 'codex-accounts', 'mcp-tokens'];
const SECRET_DATA_FILES = ['harness.db', 'harness.db-wal', 'harness.db-shm', '.reset-requested'];

const PATH_TOOLS = ['Read', 'Edit', 'Write'] as const;

/** An absolute folder as a Claude Code path rule (`//` = from the filesystem root). */
export function folderRule(tool: string, absDir: string): string {
  return `${tool}(/${absDir.replace(/\/+$/, '')}/**)`;
}

export function secretDenyRules(dataDir: string | null): string[] {
  const rules: string[] = [];
  for (const tool of PATH_TOOLS) {
    for (const d of SECRET_HOME_DIRS) rules.push(`${tool}(~/${d}/**)`);
    for (const f of SECRET_HOME_FILES) rules.push(`${tool}(~/${f})`);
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
export function scopeAgentPermissions(input: { allowedTools: string[]; dirs: string[]; dataDir: string | null; extraAllow?: string[] }): {
  allowedTools: string[];
  allow: string[];
  deny: string[];
} {
  const bare = new Set<string>(PATH_TOOLS);
  const scoped = input.allowedTools.filter((t) => bare.has(t));
  const allow = [...scoped.flatMap((tool) => input.dirs.map((d) => folderRule(tool, d))), ...(input.extraAllow ?? [])];
  return { allowedTools: input.allowedTools.filter((t) => !bare.has(t)), allow, deny: secretDenyRules(input.dataDir) };
}
