import { lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, relative, sep } from 'node:path';
import type Anthropic from '@anthropic-ai/sdk';
import {
  SKILL_NAME_RE,
  parseSkillMarkdown,
  runnerFor,
  skillMarkdown,
  type CustomSkill,
  type SkillFile,
  type SkillOption,
  type SkillRunner,
} from '@shared/skills';
import type { Account } from '@shared/types';
import type { BackendContext } from '../backends/types';
import { cliConfigDir } from '../backends/types';
import type { Repos } from '../db/repos/index';
import { readJsonSetting } from '../lib/jsonSetting';
import type { Tracker } from '../metrics/metrics';
import bundled from './bundled.json';

/** Anthropic's managed skills (verify with Refresh; the API lists the current set). */
export const ANTHROPIC_SKILLS = ['pptx', 'xlsx', 'docx', 'pdf'];
const OPENAI_TOOLS = [
  { type: 'code_interpreter', label: 'Code interpreter', description: 'OpenAI runs Python in a sandbox; files it makes are saved to the chat' },
  { type: 'web_search', label: 'Web search', description: 'OpenAI searches the web and cites sources' },
] as const;
const MARKER = '.brian-skill';
const MAX_IMPORT_BYTES = 512 * 1024;

export interface SkillInput {
  name: string;
  description: string;
  body: string;
  files: SkillFile[];
}

/** What a turn on one account runs with, and what it had to leave out. */
export interface SkillPlan {
  runner: SkillRunner | null;
  anthropic: { type: 'anthropic' | 'custom'; skill_id: string; version: string }[];
  openaiTools: string[];
  /** Claude Code: turn on the Skill tool (and file tools confined to attachDir). */
  claudeSkills: boolean;
  /** Where files the model makes are saved. */
  attachDir: string;
  used: string[];
  /** Skills left out of this turn, with the skill's name and why. */
  dropped: { id: string; label: string; reason: string }[];
}

export interface SkillsDeps {
  repos: Repos;
  ctx: Pick<BackendContext, 'userDataDir'>;
  /** Decrypted API key for an account. */
  apiKey(accountId: string): string | null;
  /** Tests inject a fake client. */
  anthropic?(apiKey: string): Pick<Anthropic, 'skills'>;
  tracker?: Pick<Tracker, 'track'>;
  onChanged(): void;
}

/**
 * Custom skills: authored once, synced as a new version to the
 * Anthropic org (Skills API, via an API account's key) and written as a folder into each
 * chosen Claude Code / Codex account's config dir. Also resolves, per turn, which selected
 * skills the serving account can run.
 */
export class SkillsService {
  constructor(private readonly deps: SkillsDeps) {}

  private get repos() {
    return this.deps.repos;
  }

  list(): CustomSkill[] {
    return this.repos.skills.list();
  }

  create(input: SkillInput): CustomSkill {
    const s = this.repos.skills.create(validate(input, this.repos, null));
    this.deps.tracker?.track('skill_created', { refKind: 'skill', refId: s.id, meta: { name: s.name, files: s.files.length } });
    this.deps.onChanged();
    return s;
  }

  /** Saves an edit; every synced target gets the new version (errors are recorded per target). */
  async update(id: string, patch: Partial<SkillInput> & { enabled?: boolean }): Promise<CustomSkill> {
    const cur = this.get(id);
    const next = validate(
      { name: patch.name ?? cur.name, description: patch.description ?? cur.description, body: patch.body ?? cur.body, files: patch.files ?? cur.files },
      this.repos,
      id,
    );
    if (next.name !== cur.name) for (const t of cur.syncs.filter((x) => x.target.startsWith('cli:'))) await this.removeCliFolder(cur, t.target).catch(() => {});
    this.repos.skills.update(id, { ...next, enabled: patch.enabled ?? cur.enabled });
    const changed =
      next.name !== cur.name || next.description !== cur.description || next.body !== cur.body || JSON.stringify(next.files) !== JSON.stringify(cur.files);
    if (changed) for (const t of cur.syncs) await this.sync(id, t.target);
    this.deps.onChanged();
    return this.get(id);
  }

  async delete(id: string): Promise<void> {
    const s = this.get(id);
    for (const t of s.syncs) await this.unsync(id, t.target).catch(() => {});
    this.repos.skills.delete(id);
    this.deps.onChanged();
  }

  /** Makes the synced targets exactly `targets` (adds and removes as needed). */
  async setTargets(id: string, targets: string[]): Promise<CustomSkill> {
    const s = this.get(id);
    const want = new Set(targets);
    for (const t of s.syncs) if (!want.has(t.target)) await this.unsync(id, t.target);
    for (const t of want) if (!s.syncs.some((x) => x.target === t && x.status === 'ok')) await this.sync(id, t);
    this.deps.onChanged();
    return this.get(id);
  }

  /** Pushes the skill to one target: a new Skills API version, or the folder in a CLI config dir. */
  async sync(id: string, target: string): Promise<void> {
    const s = this.get(id);
    const prev = s.syncs.find((x) => x.target === target);
    const record = (patch: { remoteId?: string | null; version?: string | null; status: 'ok' | 'error'; error?: string | null }) =>
      this.repos.skills.setSync({
        skillId: id,
        target,
        remoteId: patch.remoteId !== undefined ? patch.remoteId : (prev?.remoteId ?? null),
        version: patch.version !== undefined ? patch.version : (prev?.version ?? null),
        syncedAt: Date.now(),
        status: patch.status,
        error: patch.error ?? null,
      });
    try {
      const account = this.account(target);
      if (target.startsWith('anthropic:')) {
        if (account.kind !== 'api' || account.family !== 'anthropic' || !account.providerBuiltin)
          throw new Error('Custom skills upload to the Anthropic API with a built-in Anthropic API-key account');
        const client = await this.client(account);
        const { toFile } = await import('@anthropic-ai/sdk');
        const files = await Promise.all(allFiles(s).map((f) => toFile(Buffer.from(f.content, 'utf8'), `${s.name}/${f.path}`)));
        if (prev?.remoteId) {
          const v = await client.skills.versions.create(prev.remoteId, { files });
          record({ version: v.id, status: 'ok' });
        } else {
          const created = await client.skills.create({ files, display_name: s.name });
          record({ remoteId: created.id, version: created.latest_version_id, status: 'ok' });
        }
      } else if (target.startsWith('cli:')) {
        if (account.kind !== 'cli') throw new Error('Not a subscription (CLI) account');
        const dir = join(skillsDirOf(account, this.deps.ctx), s.name);
        await writeSkillFolder(dir, s);
        record({ remoteId: dir, version: String(s.updatedAt), status: 'ok' });
      } else throw new Error(`Unknown sync target ${target}`);
    } catch (e) {
      record({ status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  }

  async unsync(id: string, target: string): Promise<void> {
    const s = this.get(id);
    const sync = s.syncs.find((x) => x.target === target);
    if (sync?.remoteId && target.startsWith('anthropic:')) {
      try {
        const client = await this.client(this.account(target));
        // A skill can only be deleted once its versions are gone.
        for await (const v of client.skills.versions.list(sync.remoteId)) await client.skills.versions.delete(v.id, { skill_id: sync.remoteId });
        await client.skills.delete(sync.remoteId);
      } catch {
        /* the remote copy may already be gone; forget it locally either way */
      }
    }
    if (target.startsWith('cli:')) await this.removeCliFolder(s, target).catch(() => {});
    this.repos.skills.removeSync(id, target);
  }

  /** Reads a skill folder (SKILL.md plus text files) into a new custom skill. */
  async importFolder(dir: string): Promise<CustomSkill> {
    const md = await readFile(join(dir, 'SKILL.md'), 'utf8').catch(() => {
      throw new Error(`${dir} has no SKILL.md`);
    });
    const { name, description, body } = parseSkillMarkdown(md);
    const files: SkillFile[] = [];
    for (const path of await walk(dir)) {
      if (path === 'SKILL.md' || path.endsWith(MARKER)) continue;
      const full = join(dir, path);
      if ((await stat(full)).size > MAX_IMPORT_BYTES) continue;
      const buf = await readFile(full);
      if (buf.includes(0)) continue; // binary files aren't supported yet
      files.push({ path: path.split(sep).join('/'), content: buf.toString('utf8') });
    }
    return this.create({ name, description, body, files });
  }

  /** Writes the skill as a new <dir>/<name>/ (SKILL.md plus files), usable by Claude Code directly; refuses if that name is taken. */
  async exportFolder(id: string, dir: string): Promise<string> {
    const s = this.get(id);
    const out = join(dir, s.name);
    await writeSkillFolder(out, s, false);
    return out;
  }

  /** Everything the Skills chip can offer. */
  options(): SkillOption[] {
    const cached = this.anthropicCache();
    return [
      ...(cached.length ? cached : ANTHROPIC_SKILLS.map((n) => ({ id: n, name: n }))).map((s) => ({
        id: `builtin:anthropic-api:${s.id}`,
        label: s.name,
        kind: 'builtin' as const,
        description: `Anthropic skill (${s.name}); runs in Anthropic's code execution sandbox and returns files`,
        runners: ['anthropic-api'] as SkillRunner[],
      })),
      ...(bundled.skills as { name: string; description: string }[]).map((b) => ({
        id: `builtin:claude-cli:${b.name}`,
        label: `/${b.name}`,
        kind: 'builtin' as const,
        description: `${b.description} (bundled with Claude Code; list may be out of date)`,
        runners: ['claude-cli'] as SkillRunner[],
      })),
      ...OPENAI_TOOLS.map((t) => ({
        id: `tool:openai:${t.type}`,
        label: t.label,
        kind: 'provider_tool' as const,
        description: t.description,
        runners: ['openai-api'] as SkillRunner[],
      })),
      ...this.repos.skills
        .list()
        .filter((s) => s.enabled)
        .map((s) => ({ id: `custom:${s.id}`, label: s.name, kind: 'custom' as const, description: s.description, runners: runnersOf(s, this.repos) })),
    ];
  }

  /** Lists the org's skills (Anthropic's managed ones) with an API account's key, and caches them. */
  async refreshAnthropic(accountId: string): Promise<SkillOption[]> {
    const account = this.repos.accounts.get(accountId);
    if (!account || account.kind !== 'api' || account.family !== 'anthropic' || !account.providerBuiltin)
      throw new Error('Pick a built-in Anthropic API-key account');
    const out: { id: string; name: string }[] = [];
    const client = await this.client(account);
    for await (const s of client.skills.list({ source: 'anthropic' })) out.push({ id: s.id, name: s.display_name || s.id });
    this.repos.settings.set('skills_anthropic_cache', JSON.stringify(out));
    this.deps.onChanged();
    return this.options();
  }

  /**
   * The selected skills this account can run this turn. The skills.use task kind gates all
   * of them (observe = none); anything the account can't run is dropped with a reason.
   */
  plan(account: Account, selected: string[], conversationId: string): SkillPlan {
    const runner = runnerFor(account.family, account.kind, account.providerBuiltin);
    const plan: SkillPlan = {
      runner,
      anthropic: [],
      openaiTools: [],
      claudeSkills: false,
      attachDir: join(this.deps.ctx.userDataDir, 'attachments', conversationId),
      used: [],
      dropped: [],
    };
    if (!selected.length) return plan;
    const byId = new Map(this.options().map((o) => [o.id, o]));
    const drop = (id: string, reason: string) => plan.dropped.push({ id, label: byId.get(id)?.label ?? id.split(':').pop()!, reason });
    if (!this.repos.autonomy.atLeast('skills.use', 'propose')) {
      for (const id of selected) drop(id, 'skills.use is set to Observe (Settings › Autonomy)');
      return plan;
    }
    for (const id of selected) {
      const opt = byId.get(id);
      if (!opt) {
        drop(id, 'no longer available');
        continue;
      }
      if (!runner || !opt.runners.includes(runner)) {
        const synced = opt.kind === 'custom' && (runner === 'claude-cli' || runner === 'codex-cli' || runner === 'anthropic-api');
        drop(
          id,
          synced
            ? `not synced to ${account.label} (Settings › Tools & skills)`
            : `${account.label} can't run it (${runner ? runner.replace('-', ' ') : 'an OpenAI/Anthropic-compatible provider'})`,
        );
        continue;
      }
      if (runner === 'anthropic-api') {
        if (id.startsWith('builtin:')) plan.anthropic.push({ type: 'anthropic', skill_id: id.split(':')[2]!, version: 'latest' });
        else {
          const sync = this.repos.skills.get(id.slice('custom:'.length))?.syncs.find((x) => x.target === `anthropic:${account.id}` && x.status === 'ok');
          if (!sync?.remoteId) {
            drop(id, `not synced to ${account.label}`);
            continue;
          }
          plan.anthropic.push({ type: 'custom', skill_id: sync.remoteId, version: 'latest' });
        }
      } else if (runner === 'openai-api') plan.openaiTools.push(id.split(':')[2]!);
      else if (runner === 'claude-cli') plan.claudeSkills = true;
      // codex: skills in its CODEX_HOME load on their own; nothing to pass.
      plan.used.push(id);
    }
    return plan;
  }

  /** skill_used per skill a finished turn ran with. */
  trackUsed(plan: SkillPlan, refs: { conversationId: string; accountId: string | null; modelId: string | null }): void {
    for (const id of plan.used) {
      this.deps.tracker?.track('skill_used', {
        refKind: 'conversation',
        refId: refs.conversationId,
        accountId: refs.accountId,
        modelId: refs.modelId,
        meta: { skill: id, kind: id.startsWith('custom:') ? 'custom' : id.startsWith('tool:') ? 'provider_tool' : 'builtin', runner: plan.runner },
      });
    }
  }

  // ---------------------------------------------------------------- helpers

  private get(id: string): CustomSkill {
    const s = this.repos.skills.get(id);
    if (!s) throw new Error('Unknown skill');
    return s;
  }

  private account(target: string): Account {
    const a = this.repos.accounts.get(target.slice(target.indexOf(':') + 1));
    if (!a) throw new Error('That account no longer exists');
    return a;
  }

  /** The SDK is loaded by the first upload or listing, not when the app starts. */
  private async client(account: Account): Promise<Pick<Anthropic, 'skills'>> {
    const key = this.deps.apiKey(account.id);
    if (!key) throw new Error(`${account.label} has no API key`);
    if (this.deps.anthropic) return this.deps.anthropic(key);
    const { default: Sdk } = await import('@anthropic-ai/sdk');
    return new Sdk({ apiKey: key, maxRetries: 1 });
  }

  private anthropicCache(): { id: string; name: string }[] {
    return readJsonSetting<{ id: string; name: string }[]>(this.repos.settings, 'skills_anthropic_cache', []);
  }

  private async removeCliFolder(s: CustomSkill, target: string): Promise<void> {
    const a = this.repos.accounts.get(target.slice(4));
    if (!a) return;
    const dir = join(skillsDirOf(a, this.deps.ctx), s.name);
    if (await writtenByBrian(dir, s.id)) await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Whether Brian wrote `dir` for this skill: a real folder (not a link) holding the marker file
 * with the skill's id. Anything else at that path is the user's, and is never removed or replaced.
 */
async function writtenByBrian(dir: string, id: string): Promise<boolean> {
  if (!(await lstat(dir).catch(() => null))?.isDirectory()) return false;
  const marker = join(dir, MARKER);
  if (!(await lstat(marker).catch(() => null))?.isFile()) return false;
  return (await readFile(marker, 'utf8')).trim() === id;
}

/** A CLI account's skills folder: <CLAUDE_CONFIG_DIR or CODEX_HOME>/skills (the CLI default dir when shared). */
export function skillsDirOf(account: Account, ctx: Pick<BackendContext, 'userDataDir'>): string {
  const dir = cliConfigDir(account, ctx as BackendContext) ?? join(homedir(), account.family === 'anthropic' ? '.claude' : '.codex');
  return join(dir, 'skills');
}

function allFiles(s: Pick<CustomSkill, 'name' | 'description' | 'body' | 'files'>): SkillFile[] {
  return [{ path: 'SKILL.md', content: skillMarkdown(s) }, ...s.files];
}

/**
 * Writes the skill as `dir`. A synced folder (marker = true) replaces only a folder Brian wrote for
 * this skill; an export never replaces anything. Whatever else is at `dir` is left as it is.
 */
async function writeSkillFolder(dir: string, s: CustomSkill, marker = true): Promise<void> {
  const parent = dirname(dir);
  await mkdir(parent, { recursive: true });
  if (marker && (await writtenByBrian(dir, s.id))) await rm(dir, { recursive: true, force: true });
  // Not recursive: it fails if anything (a folder, a file, a link) already has the name, including on a case-insensitive disk.
  await mkdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code !== 'EEXIST') throw e;
    throw new Error(
      marker
        ? `A folder named "${basename(dir)}" already exists in ${parent} and was not written by Brian for this skill, so it was left as it is. Move it away or rename the skill, then sync again.`
        : `A folder named "${basename(dir)}" already exists in ${parent}. Export never replaces a folder: choose another folder, or move that one away first.`,
    );
  });
  for (const f of allFiles(s)) {
    const target = join(dir, f.path);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, f.content, 'utf8');
  }
  if (marker) await writeFile(join(dir, MARKER), s.id, 'utf8');
}

async function walk(root: string, sub = ''): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(join(root, sub), { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const rel = sub ? join(sub, e.name) : e.name;
    if (e.isDirectory()) out.push(...(await walk(root, rel)));
    else if (e.isFile()) out.push(rel);
    if (out.length > 200) break;
  }
  return out;
}

function runnersOf(s: CustomSkill, repos: Repos): SkillRunner[] {
  const out = new Set<SkillRunner>();
  for (const sync of s.syncs) {
    if (sync.status !== 'ok') continue;
    const a = repos.accounts.get(sync.target.slice(sync.target.indexOf(':') + 1));
    const r = a ? runnerFor(a.family, a.kind, a.providerBuiltin) : null;
    if (r) out.add(r);
  }
  return [...out];
}

function validate(input: SkillInput, repos: Repos, selfId: string | null): SkillInput {
  const name = input.name.trim();
  if (!SKILL_NAME_RE.test(name)) throw new Error('Name: lowercase letters, digits and hyphens (max 64), e.g. "release-notes"');
  const other = repos.skills.byName(name);
  if (other && other.id !== selfId) throw new Error(`A skill named "${name}" already exists`);
  const description = input.description.trim();
  if (!description) throw new Error('A description is required: it tells the model when to use the skill');
  if (description.length > 1024) throw new Error('Description: at most 1024 characters');
  if (!input.body.trim()) throw new Error('The SKILL.md body is empty');
  const seen = new Set<string>();
  for (const f of input.files) {
    const p = normalize(f.path).split(sep).join('/');
    if (
      !p ||
      isAbsolute(f.path) ||
      p.startsWith('..') ||
      relative('.', p).startsWith('..') ||
      p === 'SKILL.md' ||
      p.split('/').some((x) => x.startsWith('.'))
    ) {
      throw new Error(`File path "${f.path}" must be relative, inside the skill folder, not hidden, and not SKILL.md`);
    }
    if (seen.has(p)) throw new Error(`Duplicate file ${p}`);
    seen.add(p);
  }
  return { name, description, body: input.body, files: input.files.map((f) => ({ path: normalize(f.path).split(sep).join('/'), content: f.content })) };
}
