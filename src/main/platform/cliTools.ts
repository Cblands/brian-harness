import { execFile } from 'node:child_process';
import { testEnv } from './testMode';
import { realpath } from 'node:fs/promises';
import type { ToolId, ToolInfo } from '@shared/types';
import { cliBaseEnv, which } from './shellEnv';

interface ToolSpec {
  id: ToolId;
  label: string;
  usedFor: string;
  command: string;
  brewName: string;
  otherUpdate: string;
  install: string;
  /** npm package whose dist-tags give the newest releases per channel. */
  npm?: string;
}

const TOOLS: ToolSpec[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    usedFor: 'Claude subscription chats, reviews and the conflict agent',
    command: 'claude',
    brewName: 'claude-code',
    otherUpdate: 'claude update',
    install: 'brew install --cask claude-code@latest',
    npm: '@anthropic-ai/claude-code',
  },
  {
    id: 'codex',
    label: 'Codex CLI',
    usedFor: 'ChatGPT subscription chats and reviews',
    command: 'codex',
    brewName: 'codex',
    otherUpdate: 'npm install -g @openai/codex@latest',
    install: 'brew install codex',
    npm: '@openai/codex',
  },
  {
    id: 'gh',
    label: 'GitHub CLI',
    usedFor: 'The PRs tab (reads, and writes you approve)',
    command: 'gh',
    brewName: 'gh',
    otherUpdate: 'gh upgrade instructions: https://cli.github.com',
    install: 'brew install gh',
  },
  {
    id: 'git',
    label: 'Git',
    usedFor: 'Conflict resolution (fetch, worktrees, push)',
    command: 'git',
    brewName: 'git',
    otherUpdate: 'Install Apple software updates (Command Line Tools)',
    install: 'xcode-select --install',
  },
];

/** "2.1.212 (Claude Code)", "codex-cli 0.158.0", "gh version 2.83.0 (…)", "git version 2.50.1 (…)" → x.y.z */
export function parseVersion(output: string): string | null {
  return /(\d+\.\d+(?:\.\d+)?)/.exec(output)?.[1] ?? null;
}

/** Numeric dotted-version comparison: <0, 0, >0. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d) return d;
  }
  return 0;
}

export interface Channels {
  latest: string | null;
  /** Claude Code's stable channel (what Homebrew's `claude-code` cask ships). */
  stable: string | null;
}

/**
 * How to update this install, plus a note when the obvious command can't reach the version
 * needed. Homebrew has two Claude Code casks: `claude-code` follows the stable channel (it can
 * trail the newest release by a week or more) and `claude-code@latest` the latest channel.
 */
export function updatePlan(
  spec: Pick<ToolSpec, 'id' | 'brewName' | 'otherUpdate'>,
  realPath: string | null,
  ctx: { version: string | null; required: string | null; channels: Channels | null } = { version: null, required: null, channels: null },
): { command: string; channel: 'stable' | 'latest' | null; note: string | null } {
  const brew = !!realPath && /\/(Cellar|Caskroom)\//.test(realPath);
  if (spec.id !== 'claude') return { command: brew ? `brew upgrade ${spec.brewName}` : spec.otherUpdate, channel: null, note: null };
  if (brew && /\/Caskroom\/claude-code@latest\//.test(realPath!)) return { command: 'brew upgrade --cask claude-code@latest', channel: 'latest', note: null };
  if (brew) {
    const { required, channels } = ctx;
    const stable = channels?.stable ?? null;
    const target = required ?? channels?.latest ?? null;
    if (required && stable && compareVersions(required, stable) > 0) {
      return {
        command: 'brew uninstall --cask claude-code && brew install --cask claude-code@latest',
        channel: 'stable',
        note: `Homebrew's claude-code cask follows the stable channel (${stable}), which is older than the ${target} needed; claude-code@latest follows the latest channel${channels?.latest ? ` (${channels.latest})` : ''}. Logins are kept.`,
      };
    }
    return { command: 'brew upgrade --cask claude-code', channel: 'stable', note: null };
  }
  return { command: spec.otherUpdate, channel: 'latest', note: null };
}

/** Newest published versions (npm dist-tags); null when offline or unknown. */
export async function fetchChannels(pkg: string, fetchImpl: typeof fetch = fetch): Promise<Channels | null> {
  try {
    const res = await fetchImpl(`https://registry.npmjs.org/-/package/${pkg}/dist-tags`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const tags = (await res.json()) as Record<string, string>;
    const clean = (v: string | undefined) => (v && /^\d+\.\d+\.\d+$/.test(v) ? v : null);
    return { latest: clean(tags.latest), stable: clean(tags.stable) };
  } catch {
    return null;
  }
}

/** The highest "version X or newer is required" a recent Claude Code failure asked for. */
export function requiredClaudeVersion(errors: string[]): string | null {
  let best: string | null = null;
  for (const e of errors) {
    const m = /Claude Code [\d.]+ does not support this model; version ([\d.]+) or newer is required/i.exec(e);
    if (m && (!best || compareVersions(m[1]!, best) > 0)) best = m[1]!;
  }
  return best;
}

function run(bin: string, args: string[], path: string): Promise<string> {
  const env = { ...cliBaseEnv(path), DISABLE_AUTOUPDATER: '1', NO_COLOR: '1' };
  return new Promise((resolve, reject) => {
    execFile(bin, args, { env, timeout: 15_000 }, (err, stdout, stderr) => {
      if (err) reject(new Error((stderr || err.message).trim().slice(0, 300)));
      else resolve(`${stdout}`.trim() || `${stderr}`.trim());
    });
  });
}

/**
 * Which binary Brian actually runs for each CLI (same PATH lookup as the backends and the
 * GitHub client) and its version. `recentErrors` lets a "needs version X" failure flag the
 * installed CLI as outdated until it is updated.
 */
export async function toolVersions(path: string, recentErrors: string[] = [], fetchImpl: typeof fetch = fetch): Promise<ToolInfo[]> {
  const needClaude = requiredClaudeVersion(recentErrors);
  return Promise.all(
    TOOLS.map(async (t): Promise<ToolInfo> => {
      const channelsP = t.npm ? fetchChannels(t.npm, fetchImpl) : Promise.resolve(null);
      const override = t.id === 'gh' ? testEnv('BRIAN_GH_BIN') : undefined;
      const bin = override || (await which(t.command, path));
      const base = { id: t.id, label: t.label, usedFor: t.usedFor, install: t.install };
      const none = { latest: null, stable: null, newer: null, channel: null, note: null };
      if (!bin) {
        return {
          ...base,
          ...none,
          path: null,
          realPath: null,
          version: null,
          raw: null,
          error: 'Not found on PATH',
          updateCommand: null,
          requiredAtLeast: null,
          outdated: false,
        };
      }
      const real = await realpath(bin).catch(() => bin);
      let version: string | null = null;
      let raw: string | null = null;
      let error: string | null = null;
      try {
        raw = (await run(bin, ['--version'], path)).split('\n')[0]!.trim();
        version = parseVersion(raw);
      } catch (e) {
        error = e instanceof Error ? e.message : String(e);
      }
      const channels = await channelsP;
      const required = t.id === 'claude' ? needClaude : null;
      const outdated = !!(required && version && compareVersions(version, required) < 0);
      const plan = updatePlan(t, real, { version, required: outdated ? required : null, channels });
      // The newest release on the channel this install follows, when newer than what's installed.
      const channelNewest = plan.channel === 'stable' ? (channels?.stable ?? null) : (channels?.latest ?? null);
      const newer = version && channelNewest && compareVersions(channelNewest, version) > 0 ? channelNewest : null;
      return {
        ...base,
        path: bin,
        realPath: real === bin ? null : real,
        version,
        raw,
        error,
        updateCommand: plan.command,
        requiredAtLeast: outdated ? required : null,
        outdated,
        latest: channels?.latest ?? null,
        stable: channels?.stable ?? null,
        newer,
        channel: plan.channel,
        note: plan.note,
      };
    }),
  );
}
