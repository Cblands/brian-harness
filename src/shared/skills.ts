/**
 * Skills: provider skills (Anthropic's managed skills,
 * Claude Code's own), OpenAI's built-in tools shown alongside them, and custom skills
 * authored once in Brian and synced to each place that runs them.
 */
import type { AccountKind, ProviderFamily } from './types';

export interface SkillFile {
  /** Relative to the skill folder, e.g. "reference/style.md". */
  path: string;
  content: string;
}

export type SkillSyncStatus = 'ok' | 'error' | 'stale';

export interface SkillSync {
  skillId: string;
  /** 'anthropic:<account id>' or 'cli:<account id>'. */
  target: string;
  remoteId: string | null;
  version: string | null;
  syncedAt: number | null;
  status: SkillSyncStatus;
  error: string | null;
}

export interface CustomSkill {
  id: string;
  /** SKILL.md frontmatter name: lowercase letters, digits and hyphens. */
  name: string;
  description: string;
  body: string;
  files: SkillFile[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  syncs: SkillSync[];
}

/** Where a skill can run. */
export type SkillRunner = 'anthropic-api' | 'openai-api' | 'claude-cli' | 'codex-cli';

/** One choice in the Skills chip. ids: builtin:<runner>:<name> | custom:<skill id> | tool:openai:<type>. */
export interface SkillOption {
  id: string;
  label: string;
  kind: 'builtin' | 'custom' | 'provider_tool';
  description: string;
  runners: SkillRunner[];
}

export const SKILL_NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function runnerFor(family: ProviderFamily, kind: AccountKind, builtinProvider: boolean): SkillRunner | null {
  if (kind === 'cli') return family === 'anthropic' ? 'claude-cli' : 'codex-cli';
  // Skills and built-in tools need the providers' own APIs (not OpenAI-compatible proxies).
  if (!builtinProvider) return null;
  return family === 'anthropic' ? 'anthropic-api' : 'openai-api';
}

/** SKILL.md for a custom skill: the frontmatter the Skills API and both CLIs read, then the body. */
export function skillMarkdown(s: Pick<CustomSkill, 'name' | 'description' | 'body'>): string {
  const desc = s.description.replace(/\n+/g, ' ').trim();
  return `---\nname: ${s.name}\ndescription: ${JSON.stringify(desc)}\n---\n\n${s.body.trim()}\n`;
}

/** Parses SKILL.md (frontmatter name/description, then the body). */
export function parseSkillMarkdown(text: string): { name: string; description: string; body: string } {
  const m = /^---\s*\n([\s\S]*?)\n---\s*\n?([\s\S]*)$/.exec(text.replace(/^\uFEFF/, ''));
  if (!m) throw new Error('SKILL.md needs a frontmatter block (--- name / description ---)');
  const field = (k: string) => {
    const line = new RegExp(`^${k}:\\s*(.*)$`, 'm').exec(m[1]!)?.[1]?.trim() ?? '';
    if (/^".*"$/.test(line)) {
      try {
        return JSON.parse(line) as string;
      } catch {
        return line.slice(1, -1);
      }
    }
    return line.replace(/^'(.*)'$/, '$1');
  };
  const name = field('name');
  const description = field('description');
  if (!name) throw new Error('SKILL.md frontmatter has no name');
  if (!description) throw new Error('SKILL.md frontmatter has no description');
  return { name, description, body: m[2]!.trim() };
}

export const SKILL_TEMPLATE = `## When to use
Describe the situations where this skill applies.

## Instructions
1. Step one.
2. Step two.

## Examples
Show one short example of good output.
`;
