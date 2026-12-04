import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { pickRunbook, renderRunbook, runbookFromMarkdown, runbookMatches, runbookToMarkdown, type RunbookInput } from '../src/shared/runbooks';
import { Runbooks } from '../src/main/oncall/runbooks';
import type { AlertInput } from '../src/main/db/repos/oncall';
import { testDb } from './helpers/db';

const alert = (p: Partial<AlertInput> = {}): AlertInput => ({
  id: p.id ?? 'A1',
  tinyId: '7',
  alias: 'db-cpu-orders',
  message: 'DB CPU high on orders',
  description: 'cpu > 90%',
  priority: 'P2',
  status: 'open',
  acknowledged: false,
  acknowledgedBy: null,
  owner: null,
  responders: [],
  tags: ['db', 'orders'],
  source: 'cloudwatch-alarms',
  details: { cluster: 'orders-db' },
  entity: null,
  count: 1,
  scope: 'mine',
  createdAt: 1,
  updatedAt: 1,
  ...p,
});

const input = (p: Partial<RunbookInput> = {}): RunbookInput => ({
  name: 'R',
  match: {},
  body: 'b',
  logEnv: null,
  enabled: true,
  reinvestigateOnUpdate: false,
  autoClose: false,
  ...p,
});

describe('runbook matching', () => {
  it('needs every set rule to hold (regex, alias prefix, tags any-of, source glob, priority)', () => {
    const a = alert();
    expect(runbookMatches({ message: 'cpu\\s+high', aliasPrefix: 'DB-CPU', tagsAny: ['web', 'DB'], source: 'cloudwatch-*', priorities: ['P1', 'P2'] }, a)).toBe(
      true,
    );
    expect(runbookMatches({ message: 'memory' }, a)).toBe(false);
    expect(runbookMatches({ aliasPrefix: 'web-' }, a)).toBe(false);
    expect(runbookMatches({ tagsAny: ['web'] }, a)).toBe(false);
    expect(runbookMatches({ source: 'datadog' }, a)).toBe(false);
    expect(runbookMatches({ priorities: ['P1'] }, a)).toBe(false);
    expect(runbookMatches({ message: '(' }, a)).toBe(false); // invalid regex matches nothing
  });

  it('first enabled match in order wins; the Default catches the rest', () => {
    const { repos } = testDb();
    const generic = repos.runbooks.create(input({ name: 'Any DB', match: { tagsAny: ['db'] } }));
    const specific = repos.runbooks.create(input({ name: 'Orders CPU', match: { message: 'cpu', aliasPrefix: 'db-cpu' } }));
    const off = repos.runbooks.create(input({ name: 'Disabled', match: {}, enabled: false }));
    expect(pickRunbook(repos.runbooks.list(), alert())!.id).toBe(generic.id);
    repos.runbooks.move(specific.id, -1);
    expect(repos.runbooks.list().map((r) => r.name)).toEqual(['Orders CPU', 'Any DB', 'Disabled', 'Default']);
    expect(pickRunbook(repos.runbooks.list(), alert())!.id).toBe(specific.id);
    expect(pickRunbook(repos.runbooks.list(), alert({ tags: [], message: 'disk full', alias: null }))!.name).toBe('Default');
    expect(off.enabled).toBe(false);
    expect(() => repos.runbooks.delete(repos.runbooks.getDefault()!.id)).toThrow(/Default/);
    // The Default can be edited but always matches everything.
    const def = repos.runbooks.update(repos.runbooks.getDefault()!.id, { match: { message: 'x' }, enabled: false, body: 'mine' });
    expect(def).toMatchObject({ match: {}, enabled: true, body: 'mine' });
  });
});

describe('runbook variables', () => {
  it('fills alert fields, details and env, and leaves unknown variables visible', () => {
    const a = alert();
    const out = renderRunbook(
      '{{alert.message}} / {{ alert.details.cluster }} / {{alert.details.nope}} / {{env}} / {{alert.priority}} / {{alert.oops}}',
      { ...a, details: a.details },
      'prod',
    );
    expect(out).toBe('DB CPU high on orders / orders-db / (no detail "nope") / prod / P2 / {{alert.oops}}');
    expect(renderRunbook('{{env}}', a, null)).toBe('(no AWS environment set)');
  });
});

describe('runbook files', () => {
  it('round-trips through Markdown with YAML front matter', () => {
    const r = input({
      name: 'Orders: DB CPU',
      match: { message: 'cpu\\s+(high|>\\s*90)', aliasPrefix: 'db-cpu', tagsAny: ['db', 'orders team'], source: 'cloudwatch-*', priorities: ['P1', 'P2'] },
      body: '# Steps\n\nCheck {{env}}.',
      logEnv: 'prod',
      reinvestigateOnUpdate: true,
      autoClose: true,
      repos: ['acme/orders', 'acme/infra'],
    });
    const md = runbookToMarkdown(r);
    expect(md.startsWith('---\nname: "Orders: DB CPU"\n')).toBe(true);
    expect(runbookFromMarkdown(md)).toEqual({ ...r, isDefault: false });
  });

  it('reads hand-written files: block lists, single quotes, missing fields', () => {
    const md = [
      '---',
      "name: 'Web 5xx'",
      'match:',
      '  tags_any:',
      '    - web',
      '    - edge',
      '  priorities: [p1, P3]',
      '---',
      'Look at the load balancer.',
    ].join('\n');
    expect(runbookFromMarkdown(md)).toMatchObject({
      name: 'Web 5xx',
      enabled: true,
      match: { tagsAny: ['web', 'edge'], priorities: ['P1', 'P3'] },
      body: 'Look at the load balancer.',
      logEnv: null,
    });
    expect(runbookFromMarkdown('Just a body', 'from-file')).toMatchObject({ name: 'from-file', body: 'Just a body', match: {} });
  });

  it('imports (replacing by name, updating the Default) and exports one file per runbook', async () => {
    const { repos } = testDb();
    const svc = new Runbooks(repos);
    const dir = mkdtempSync(join(tmpdir(), 'brian-runbooks-'));
    try {
      writeFileSync(join(dir, 'a.md'), runbookToMarkdown(input({ name: 'A', match: { tagsAny: ['x'] } })));
      writeFileSync(join(dir, 'default.md'), runbookToMarkdown({ ...input({ name: 'Default', body: 'team default' }), isDefault: true }));
      writeFileSync(join(dir, 'bad.md'), '---\nname: Bad\nmatch:\n  message: "("\n---\nx');
      const r = await svc.importFiles(['a.md', 'default.md', 'bad.md'].map((f) => join(dir, f)));
      expect(r).toMatchObject({ imported: 1, updatedDefault: true });
      expect(r.errors[0]).toMatch(/bad.md: The message pattern is not a valid regular expression/);
      expect(repos.runbooks.getDefault()!.body).toBe('team default');
      await svc.importFiles([join(dir, 'a.md')]);
      expect(repos.runbooks.list().filter((x) => x.name === 'A')).toHaveLength(1);
      const out = join(dir, 'out');
      const ex = await svc.exportTo(out);
      expect(ex.files.sort()).toEqual(['a.md', 'default.md']);
      expect(readdirSync(out).sort()).toEqual(['a.md', 'default.md']);
      expect(readFileSync(join(out, 'default.md'), 'utf8')).toContain('default: true');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('test against recent alerts', () => {
  it('shows which runbook each alert would pick, including unsaved edits', () => {
    const { repos } = testDb();
    repos.alerts.upsert(alert({ id: 'A1', createdAt: 2 }));
    repos.alerts.upsert(alert({ id: 'A2', message: 'disk full', tags: [], alias: null, createdAt: 1 }));
    const svc = new Runbooks(repos);
    expect(svc.test().map((t) => t.runbookName)).toEqual(['Default', 'Default']);
    const draft = svc.test({ id: null, input: input({ name: 'CPU', match: { message: 'cpu' } }) });
    expect(draft.map((t) => [t.alertId, t.runbookName])).toEqual([
      ['A1', 'CPU'],
      ['A2', 'Default'],
    ]);
  });
});
