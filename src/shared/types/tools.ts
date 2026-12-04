// ---------------------------------------------------------------- Command-line tools

export type ToolId = 'claude' | 'codex' | 'gh' | 'git';

export interface ToolInfo {
  id: ToolId;
  label: string;
  usedFor: string;
  /** The binary Brian runs (its PATH lookup), or null when not found. */
  path: string | null;
  /** Where `path` resolves to when it is a symlink (e.g. into Homebrew's Cellar). */
  realPath: string | null;
  version: string | null;
  /** First line of `--version`. */
  raw: string | null;
  error: string | null;
  /** How to update this install (brew when brew-managed). */
  updateCommand: string | null;
  install: string;
  /** Set when a recent failure said this version is too old. */
  requiredAtLeast: string | null;
  outdated: boolean;
  /** Newest published releases (npm dist-tags), when known. */
  latest: string | null;
  stable: string | null;
  /** Release channel this install follows (Claude Code), when known. */
  channel: 'stable' | 'latest' | null;
  /** A newer version on that channel than the one installed. */
  newer: string | null;
  /** Why the update command is what it is (e.g. switching Homebrew casks). */
  note: string | null;
}
