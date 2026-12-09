import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseSkillMarkdown, skillMarkdown } from '@shared/skills';
import { SkillsService } from '../src/main/skills/service';
import { claudeArgs, skillPathRules } from '../src/main/backends/claude-cli';
import { testRegistry } from './helpers/backends';
import { eventCount, testDb } from './helpers/db';
import { testOrchestrator } from './helpers/orchestrator';

/** A mock of the Anthropic API parts skills use: Messages (with a code execution result), Files, Skills. */
let server: Server;
let base = '';
const calls: { method: string; url: string; body: string }[] = [];
let skillSeq = 0;
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ method: req.method!, url: req.url!, body });
      const json = (o: unknown, status = 200) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(o));
      };
      const u = new URL(req.url!, 'http://x');
      if (u.pathname === '/v1/messages') {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        const ev = (type: string, data: object) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
        ev('message_start', {
          message: {
            id: 'm',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-5',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 10, output_tokens: 0 },
            container: { id: 'cntr_1', expires_at: '2099-01-01T00:00:00Z' },
          },
        });
        ev('content_block_start', {
          index: 0,
          content_block: { type: 'server_tool_use', id: 'srv_1', name: 'bash_code_execution', input: { command: 'python make.py' } },
        });
        ev('content_block_stop', { index: 0 });
        ev('content_block_start', {
          index: 1,
          content_block: {
            type: 'bash_code_execution_tool_result',
            tool_use_id: 'srv_1',
            content: {
              type: 'bash_code_execution_result',
              stdout: 'ok',
              stderr: '',
              return_code: 0,
              content: [{ type: 'bash_code_execution_output', file_id: 'file_xlsx' }],
            },
          },
        });
        ev('content_block_stop', { index: 1 });
        ev('content_block_start', { index: 2, content_block: { type: 'text', text: '' } });
        ev('content_block_delta', { index: 2, delta: { type: 'text_delta', text: 'Here is your spreadsheet.' } });
        ev('content_block_stop', { index: 2 });
        ev('message_delta', { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } });
        ev('message_stop', {});
        return res.end();
      }
      if (u.pathname === '/v1/files/file_xlsx')
        return json({
          id: 'file_xlsx',
          type: 'file',
          filename: 'budget.xlsx',
          mime_type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          size_bytes: 4,
          created_at: '2026-01-01T00:00:00Z',
          downloadable: true,
        });
      if (u.pathname === '/v1/files/file_xlsx/content') {
        res.writeHead(200, { 'content-type': 'application/octet-stream' });
        return res.end(Buffer.from('PK\u0003\u0004'));
      }
      if (u.pathname === '/v1/skills' && req.method === 'POST')
        return json({
          id: `skill_${++skillSeq}`,
          type: 'skill',
          display_name: 'x',
          latest_version_id: 'v1',
          source: { type: 'custom' },
          created_at: '',
          updated_at: '',
        });
      if (u.pathname === '/v1/skills' && req.method === 'GET') {
        const skill = (id: string, display_name: string) => ({
          id,
          type: 'skill',
          display_name,
          latest_version_id: 'l',
          source: 'anthropic',
          created_at: '',
          updated_at: '',
        });
        return json({ data: [skill('pdf-forms', 'PDF forms'), skill('untitled', '')], has_more: false, next_page: null });
      }
      const ver = /^\/v1\/skills\/([^/]+)\/versions$/.exec(u.pathname);
      if (ver && req.method === 'POST')
        return json({
          id: `v${calls.filter((c) => c.url.endsWith('/versions') && c.method === 'POST').length + 1}`,
          type: 'skill_version',
          skill_id: ver[1],
          name: 'x',
          description: '',
          created_at: '',
        });
      if (ver && req.method === 'GET')
        return json({
          data: [{ id: 'v1', type: 'skill_version', skill_id: ver[1], name: 'x', description: '', created_at: '' }],
          has_more: false,
          first_id: null,
          last_id: null,
        });
      if (req.method === 'DELETE') return json({ id: 'x', type: 'skill_deleted' });
      json({ error: { type: 'not_found', message: u.pathname } }, 404);
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

function setup() {
  const { db, repos, tracker } = testDb();
  const userDataDir = mkdtempSync(join(tmpdir(), 'brian-skills-'));
  const skills = new SkillsService({
    repos,
    ctx: { userDataDir },
    apiKey: () => 'k',
    anthropic: (key) => new Anthropic({ apiKey: key, baseURL: base, maxRetries: 0 }),
    tracker,
    onChanged: () => {},
  });
  const api = repos.accounts.create({ provider: 'anthropic', kind: 'api', label: 'Org key', config: { baseUrl: base } });
  const claude = repos.accounts.create({
    provider: 'anthropic',
    kind: 'cli',
    label: 'Max',
    config: { configDir: join(userDataDir, 'claude-accounts', 'max') },
  });
  const codex = repos.accounts.create({ provider: 'openai', kind: 'cli', label: 'ChatGPT', config: { configDir: join(userDataDir, 'codex-accounts', 'gpt') } });
  const count = (k: string) => eventCount(db, k);
  return { repos, tracker, skills, userDataDir, api, claude, codex, count };
}

const input = {
  name: 'release-notes',
  description: 'Use when writing release notes.',
  body: '## Steps\nList changes by type.',
  files: [{ path: 'reference/style.md', content: 'Short bullets.' }],
};

describe('SKILL.md', () => {
  it('writes and reads the frontmatter the Skills API and CLIs expect', () => {
    const md = skillMarkdown(input);
    expect(md.startsWith('---\nname: release-notes\ndescription: "Use when writing release notes."\n---\n')).toBe(true);
    expect(parseSkillMarkdown(md)).toEqual({ name: 'release-notes', description: 'Use when writing release notes.', body: input.body });
    expect(() => parseSkillMarkdown('no frontmatter')).toThrow(/frontmatter/);
  });
});

describe('custom skills', () => {
  it('validates names and paths, and tracks skill_created', () => {
    const { skills, count } = setup();
    expect(() => skills.create({ ...input, name: 'Bad Name' })).toThrow(/lowercase/);
    expect(() => skills.create({ ...input, files: [{ path: '../escape.md', content: 'x' }] })).toThrow(/inside the skill folder/);
    skills.create(input);
    expect(() => skills.create(input)).toThrow(/already exists/);
    expect(count('skill_created')).toBe(1);
  });

  it('syncs to a Claude Code and a Codex account as folders, and to the Anthropic org as versions', async () => {
    const { skills, api, claude, codex, userDataDir } = setup();
    const s = skills.create(input);
    const updated = await skills.setTargets(s.id, [`anthropic:${api.id}`, `cli:${claude.id}`, `cli:${codex.id}`]);
    expect(updated.syncs.map((x) => [x.target.split(':')[0], x.status])).toEqual([
      ['anthropic', 'ok'],
      ['cli', 'ok'],
      ['cli', 'ok'],
    ]);
    const claudeDir = join(userDataDir, 'claude-accounts', 'max', 'skills', 'release-notes');
    expect(readFileSync(join(claudeDir, 'SKILL.md'), 'utf8')).toContain('name: release-notes');
    expect(readFileSync(join(claudeDir, 'reference', 'style.md'), 'utf8')).toBe('Short bullets.');
    expect(existsSync(join(userDataDir, 'codex-accounts', 'gpt', 'skills', 'release-notes', 'SKILL.md'))).toBe(true);
    const upload = calls.filter((c) => c.method === 'POST' && c.url === '/v1/skills').at(-1)!;
    expect(upload.body).toContain('filename="release-notes/SKILL.md"');
    expect(upload.body).toContain('filename="release-notes/reference/style.md"');
    const remote = updated.syncs.find((x) => x.target.startsWith('anthropic'))!;
    expect(remote.remoteId).toMatch(/^skill_/);

    // An edit re-uploads as a new version and rewrites the folders.
    const edited = await skills.update(s.id, { body: '## Steps\nGroup by component.' });
    expect(calls.some((c) => c.method === 'POST' && c.url === `/v1/skills/${remote.remoteId}/versions`)).toBe(true);
    expect(edited.syncs.find((x) => x.target.startsWith('anthropic'))!.version).not.toBe(remote.version);
    expect(readFileSync(join(claudeDir, 'SKILL.md'), 'utf8')).toContain('Group by component.');

    // Unsyncing one CLI account removes only its folder; deleting removes the rest (versions first on the API).
    await skills.setTargets(s.id, [`anthropic:${api.id}`, `cli:${codex.id}`]);
    expect(existsSync(claudeDir)).toBe(false);
    await skills.delete(s.id);
    expect(existsSync(join(userDataDir, 'codex-accounts', 'gpt', 'skills', 'release-notes'))).toBe(false);
    expect(calls.some((c) => c.method === 'DELETE' && c.url === `/v1/skills/${remote.remoteId}/versions/v1`)).toBe(true);
    expect(calls.some((c) => c.method === 'DELETE' && c.url === `/v1/skills/${remote.remoteId}`)).toBe(true);
  });

  it('exports a folder and imports it back', async () => {
    const { skills, userDataDir } = setup();
    const s = skills.create(input);
    const out = await skills.exportFolder(s.id, userDataDir);
    await skills.delete(s.id);
    const back = await skills.importFolder(out);
    expect(back).toMatchObject({ name: 'release-notes', description: input.description, files: input.files });
  });
});

describe('skill folders Brian did not write', () => {
  /** A folder as someone writes it by hand: its own SKILL.md and a notes file. */
  function handWritten(dir: string) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'SKILL.md'), 'my own skill');
    writeFileSync(join(dir, 'notes.md'), 'keep me');
  }
  const contents = (dir: string) => [readFileSync(join(dir, 'SKILL.md'), 'utf8'), readFileSync(join(dir, 'notes.md'), 'utf8')];

  it('a hand-written folder of the same name survives a sync, and the sync reports it', async () => {
    const { skills, claude, userDataDir } = setup();
    const skillsDir = join(userDataDir, 'claude-accounts', 'max', 'skills');
    const mine = join(skillsDir, 'release-notes');
    handWritten(mine);
    const s = skills.create(input);
    const synced = await skills.setTargets(s.id, [`cli:${claude.id}`]);
    expect(contents(mine)).toEqual(['my own skill', 'keep me']);
    expect(existsSync(join(mine, '.brian-skill'))).toBe(false);
    const sync = synced.syncs[0]!;
    expect(sync.status).toBe('error');
    expect(sync.error).toContain(skillsDir);
    expect(sync.error).toMatch(/folder named "release-notes" already exists .* not written by Brian/);

    // Unsyncing and deleting the skill leave it alone too.
    await skills.setTargets(s.id, []);
    await skills.delete(s.id);
    expect(contents(mine)).toEqual(['my own skill', 'keep me']);
  });

  it('export refuses a folder that already holds a folder of that name', async () => {
    const { skills, userDataDir } = setup();
    const out = join(userDataDir, 'exports');
    handWritten(join(out, 'release-notes'));
    const s = skills.create(input);
    await expect(skills.exportFolder(s.id, out)).rejects.toThrow(/folder named "release-notes" already exists in .*exports/);
    expect(contents(join(out, 'release-notes'))).toEqual(['my own skill', 'keep me']);
    expect(readdirSync(join(out, 'release-notes')).sort()).toEqual(['SKILL.md', 'notes.md']);

    // A plain file of that name is refused as well.
    writeFileSync(join(out, 'other-file'), 'a file');
    const other = skills.create({ ...input, name: 'other-file' });
    await expect(skills.exportFolder(other.id, out)).rejects.toThrow(/already exists/);
    expect(readFileSync(join(out, 'other-file'), 'utf8')).toBe('a file');
  });

  it('a symlink at the target is neither followed nor removed, by sync, unsync or export', async () => {
    const { skills, claude, userDataDir } = setup();
    const s = skills.create(input);
    // What the link points to even carries this skill's marker, so only the link itself gives it away.
    const elsewhere = join(userDataDir, 'elsewhere');
    handWritten(elsewhere);
    writeFileSync(join(elsewhere, '.brian-skill'), s.id);
    const skillsDir = join(userDataDir, 'claude-accounts', 'max', 'skills');
    mkdirSync(skillsDir, { recursive: true });
    const link = join(skillsDir, 'release-notes');
    symlinkSync(elsewhere, link);

    const synced = await skills.setTargets(s.id, [`cli:${claude.id}`]);
    expect(synced.syncs[0]).toMatchObject({ status: 'error', error: expect.stringMatching(/already exists .* not written by Brian/) });
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link)).toBe(elsewhere);
    expect(contents(elsewhere)).toEqual(['my own skill', 'keep me']);

    await skills.setTargets(s.id, []);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(contents(elsewhere)).toEqual(['my own skill', 'keep me']);

    await expect(skills.exportFolder(s.id, skillsDir)).rejects.toThrow(/already exists/);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readdirSync(elsewhere).sort()).toEqual(['.brian-skill', 'SKILL.md', 'notes.md']);
  });

  it('a folder Brian wrote earlier is still replaced on the next sync', async () => {
    const { skills, claude, userDataDir } = setup();
    const dir = join(userDataDir, 'claude-accounts', 'max', 'skills', 'release-notes');
    const s = skills.create(input);
    await skills.setTargets(s.id, [`cli:${claude.id}`]);
    expect(readFileSync(join(dir, '.brian-skill'), 'utf8')).toBe(s.id);
    writeFileSync(join(dir, 'left-over.md'), 'from an older version');
    const edited = await skills.update(s.id, { body: '## Steps\nGroup by component.', files: [] });
    expect(edited.syncs[0]!.status).toBe('ok');
    expect(readFileSync(join(dir, 'SKILL.md'), 'utf8')).toContain('Group by component.');
    expect(readdirSync(dir).sort()).toEqual(['.brian-skill', 'SKILL.md']);
  });
});

describe("the organisation's Anthropic skills", () => {
  it('are listed with a built-in API-key account and take the place of the shipped list in the Skills chip', async () => {
    const { repos, skills, api, claude } = setup();
    const anthropic = (list = skills.options()) => list.filter((o) => o.runners.includes('anthropic-api') && o.kind === 'builtin').map((o) => [o.id, o.label]);
    expect(anthropic()).toContainEqual(['builtin:anthropic-api:xlsx', 'xlsx']);
    const before = calls.length;
    // A skill with no display name is shown by its id.
    const listed = [
      ['builtin:anthropic-api:pdf-forms', 'PDF forms'],
      ['builtin:anthropic-api:untitled', 'untitled'],
    ];
    expect(anthropic(await skills.refreshAnthropic(api.id))).toEqual(listed);
    const asked = new URL(calls.slice(before).find((c) => c.method === 'GET')!.url, 'http://x');
    expect([asked.pathname, asked.searchParams.get('source')]).toEqual(['/v1/skills', 'anthropic']);
    // The list is kept: a service started later offers it without asking again.
    expect(anthropic(new SkillsService({ repos, ctx: { userDataDir: '' }, apiKey: () => 'k', onChanged: () => {} }).options())).toEqual(listed);
    await expect(skills.refreshAnthropic(claude.id)).rejects.toThrow(/Pick a built-in Anthropic API-key account/);
  });
});

describe('skills per turn', () => {
  it('plan: observe drops everything; accounts that cannot run a skill drop it with a reason', () => {
    const { skills, repos, api, claude, codex } = setup();
    const a = repos.accounts.get(api.id)!;
    const sel = ['builtin:anthropic-api:xlsx', 'tool:openai:code_interpreter'];
    expect(skills.plan(a, sel, 'c1').dropped.map((d) => d.reason)).toEqual([
      'skills.use is set to Observe (Settings › Autonomy)',
      'skills.use is set to Observe (Settings › Autonomy)',
    ]);
    repos.autonomy.set('skills.use', 'propose');
    const p = skills.plan(a, sel, 'c1');
    expect(p.anthropic).toEqual([{ type: 'anthropic', skill_id: 'xlsx', version: 'latest' }]);
    expect(p.dropped).toEqual([{ id: 'tool:openai:code_interpreter', label: 'Code interpreter', reason: expect.stringMatching(/can't run it/) }]);
    // One switch: skills.use above Observe turns skills on for Claude Code accounts too.
    expect(skills.plan(repos.accounts.get(claude.id)!, ['builtin:claude-cli:simplify'], 'c1')).toMatchObject({
      claudeSkills: true,
      used: ['builtin:claude-cli:simplify'],
    });
    const custom = skills.create(input);
    expect(skills.plan(repos.accounts.get(codex.id)!, [`custom:${custom.id}`], 'c1').dropped[0]!.reason).toMatch(/can't run it|not synced/);
  });

  it('Claude Code skill turns get the Skill tool and file tools confined to the attachments folder', () => {
    const rules = skillPathRules('/data/Application Support/Brian/attachments/c1', '/data/claude/skills');
    expect(rules).toEqual([
      'Read(//data/Application Support/Brian/attachments/c1/**)',
      'Read(//data/claude/skills/**)',
      'Edit(//data/Application Support/Brian/attachments/c1/**)',
      'Write(//data/Application Support/Brian/attachments/c1/**)',
    ]);
    const args = claudeArgs(
      { skills: { claude: { skillsDir: '/data/claude/skills' }, attachDir: '/data/Application Support/Brian/attachments/c1' } } as never,
      'S',
    );
    expect(args[args.indexOf('--tools') + 1]).toBe('Skill,Read,Write,Edit');
    expect(args[args.indexOf('--allowedTools') + 1]).toBe('Skill');
    expect(args[args.indexOf('--setting-sources') + 1]).toBe('user,project');
    expect(JSON.parse(args[args.indexOf('--settings') + 1]!)).toEqual({ permissions: { allow: rules } });
    const plain = claudeArgs({} as never, 'S');
    expect(plain[plain.indexOf('--tools') + 1]).toBe('');
  });

  it('an API turn with xlsx sends container.skills + code execution, downloads the produced file, and tracks skill_used', async () => {
    const { repos, tracker, skills, api, userDataDir, count } = setup();
    repos.autonomy.set('skills.use', 'act_with_approval');
    const registry = testRegistry([], { knownModels: () => [] });
    const orchestrator = testOrchestrator({ repos, registry, secrets: { get: () => 'k', has: () => true }, tracker, skills, userDataDir });
    const c = repos.conversations.create({});
    calls.length = 0;
    const m = await orchestrator.send({
      conversationId: c.id,
      text: 'Make a budget spreadsheet',
      accountId: api.id,
      providerId: 'anthropic',
      modelId: 'claude-sonnet-5',
      skills: ['builtin:anthropic-api:xlsx'],
    }).done;
    expect(m.status).toBe('complete');
    const req = JSON.parse(calls.find((x) => x.url.startsWith('/v1/messages'))!.body);
    expect(req.container).toEqual({ skills: [{ type: 'anthropic', skill_id: 'xlsx', version: 'latest' }] });
    expect(req.tools).toEqual([{ type: 'code_execution_20260521', name: 'code_execution' }]);
    const file = m.content.blocks.find((b) => b.type === 'file') as { name: string; path: string } | undefined;
    expect(file?.name).toBe('budget.xlsx');
    expect(file!.path).toBe(join(userDataDir, 'attachments', c.id, 'budget.xlsx'));
    expect(readFileSync(file!.path).subarray(0, 2).toString()).toBe('PK');
    expect(m.meta.skills).toEqual(['builtin:anthropic-api:xlsx']);
    expect(count('skill_used')).toBe(1);
  });
});
