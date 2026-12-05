import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { untrusted, oneLine } from '@shared/untrusted';
import { truncateResult } from '../src/main/oncall/logs/types';
import { registerBuiltins } from '../src/main/tools/builtins';
import { ToolRegistry } from '../src/main/tools/registry';
import { testDb } from './helpers/db';

const KEY = 'sk-' + 'ant-api03-abcdefghijklmnopqrstuv';
const LOG = `2026-12-01T10:00:00Z ERROR upstream refused: Authorization: Bearer abc123def456ghi789\nDB_PASSWORD=hunter2hunter2 retrying postgres://orders:s3cr3tpw@db.internal/orders`;
const SECRETS = ['abc123def456ghi789', 'hunter2hunter2', 's3cr3tpw'];
const chat = { source: 'chat' as const, conversationId: 'c1' };

function registry() {
  const { db, repos, tracker } = testDb();
  const reg = new ToolRegistry({ tracker });
  registerBuiltins(reg, { repos, db, gh: { prDiff: async () => '', unresolvedThreads: async () => [] } });
  return { repos, reg };
}

describe('secrets are replaced where text is stored', () => {
  it("a model's note, in the notes table and in its search index", () => {
    const { repos } = testDb();
    const n = repos.brainNotes.create({ kind: 'investigation', title: `P2 #101 ${KEY}`, body: `The log shows:\n${LOG}`, sourceRef: null });
    for (const s of [...SECRETS, KEY]) expect(`${n.title}\n${n.body}`).not.toContain(s);
    expect(n.body).toContain('DB_PASSWORD=[redacted]');
    expect(repos.brainNotes.search('hunter2hunter2')).toEqual([]);
    expect(repos.brainNotes.search('upstream refused')).toHaveLength(1);
    // A later rewrite by a model goes through the same door.
    expect(repos.brainNotes.update(n.id, { body: `token: ${KEY}` }).body).toBe('token: [redacted]');
  });

  it('a note about code keeps its code, and loses only real tokens', () => {
    const { repos } = testDb();
    const body = `\`password: string\` should be optional, and \`const token = getToken(user)\` leaks ${KEY}.`;
    const n = repos.brainNotes.create({ kind: 'review', title: 'Review of acme/web#7', body, sourceRef: null });
    expect(n.body).toContain('`password: string` should be optional');
    expect(n.body).toContain('const token = getToken(user)');
    expect(n.body).not.toContain(KEY);
  });

  it('a note the user typed is stored as typed, and redacted when a model reads it', async () => {
    const { repos, reg } = registry();
    const n = repos.brainNotes.create({ kind: 'note', title: 'Staging login', body: 'password: hunter2hunter2', sourceRef: null, writtenBy: 'user' });
    expect(n.body).toBe('password: hunter2hunter2');
    const read = await reg.call('brain_get', { id: n.id }, chat);
    expect(read.output).toContain('password: [redacted]');
    expect(read.output).not.toContain('hunter2hunter2');
  });

  it('process logs', () => {
    const { repos } = testDb();
    repos.processes.create({
      id: 'p1',
      kind: 'investigation',
      prId: null,
      title: 'Investigate #101',
      detail: null,
      target: null,
      args: null,
      accountId: null,
      modelId: null,
    } as never);
    repos.processes.log('p1', 'info', LOG);
    const text = repos.processes
      .logs('p1')
      .map((l) => l.text)
      .join('\n');
    for (const s of SECRETS) expect(text).not.toContain(s);
    expect(text).toContain('upstream refused');
  });
});

describe('secrets are replaced where text is sent to a model', () => {
  it('log, metric and alert tool results', () => {
    const out = truncateResult(LOG);
    for (const s of SECRETS) expect(out).not.toContain(s);
    expect(out).toContain('2026-12-01T10:00:00Z ERROR upstream refused: Authorization: [redacted]');
    // Cut after redaction, so a secret cannot survive as the tail of a cut.
    expect(truncateResult(`${'x'.repeat(40)} ${KEY}`, 50)).not.toContain('sk-ant');
  });

  it('every other tool result, by shape', async () => {
    const { reg } = registry();
    reg.register({
      name: 'read_file',
      description: 'd',
      inputSchema: z.object({}),
      readOnly: true,
      source: 'builtin',
      run: async () => `password: string;\nconst key = '${KEY}';`,
    } as never);
    const r = await reg.call('read_file', {}, chat);
    expect(r.output).toBe("password: string;\nconst key = '[redacted]';");
  });

  it('every wrapped block of outside text, and every flattened field', () => {
    for (const s of SECRETS) expect(untrusted('alert description', LOG)).not.toContain(s);
    // A diff keeps its code.
    const diff = `+  password: string;\n+  const key = '${KEY}';`;
    expect(untrusted('diff', diff, { code: true })).toContain("+  password: string;\n+  const key = '[redacted]';");
    expect(oneLine(`Rotate ${KEY} (token: refresh on 401)`)).toBe('Rotate [redacted] (token: refresh on 401)');
  });
});
