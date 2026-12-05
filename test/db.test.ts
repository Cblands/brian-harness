import { describe, expect, it } from 'vitest';
import { toFtsQuery } from '../src/main/db/repos/index';
import { testDb } from './helpers/db';

describe('database', () => {
  it('migrates to the latest version and seeds models, personas, settings', () => {
    const { db, repos } = testDb();
    expect(db.pragma('user_version', { simple: true })).toBe(45);
    expect(repos.models.get('anthropic', 'claude-sonnet-5')?.inPrice).toBe(2);
    expect(repos.personas.list().length).toBeGreaterThanOrEqual(1);
    expect(repos.settings.get('cheap_model_id')).toBe('claude-haiku-4-5');
  });

  it('drops the unused snooze, seen and raw-usage columns (migration 43)', () => {
    const { db } = testDb();
    const columns = (table: string) => (db.pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);
    for (const table of ['notifications', 'action_proposals', 'agent_runs', 'alerts']) expect(columns(table)).not.toContain('snoozed_until');
    expect(columns('alerts')).not.toContain('seen_at');
    expect(columns('usage_events')).not.toContain('raw_json');
    // Neighbouring columns stay.
    expect(columns('alerts')).toContain('last_seen_at');
    expect(columns('agent_runs')).toContain('seen_at');
  });

  it('keeps user-edited prices across reseed', () => {
    const { repos } = testDb();
    repos.models.update('openai', 'gpt-5.5', { inPrice: 99 });
    expect(repos.models.get('openai', 'gpt-5.5')?.priceSource).toBe('user');
  });

  it('indexes messages into FTS and searches with prefix match', () => {
    const { repos } = testDb();
    const c = repos.conversations.create({ title: 'Kafka lag' });
    const m = repos.messages.append({
      conversationId: c.id,
      role: 'assistant',
      content: {
        blocks: [
          { type: 'thinking', text: 'secret' },
          { type: 'text', text: 'Consumer lag is growing on orders-topic' },
        ],
      },
      status: 'complete',
    });
    repos.messages.index(m);
    const hits = repos.search.query('consum');
    expect(hits.some((h) => h.kind === 'message' && h.messageId === m.id)).toBe(true);
    expect(repos.search.query('secret').filter((h) => h.kind === 'message')).toHaveLength(0);
    expect(repos.search.query('kafka').some((h) => h.kind === 'conversation')).toBe(true);
    // Punctuation in user input must not throw an FTS syntax error.
    expect(() => repos.search.query('orders-topic "x')).not.toThrow();
  });

  it('assigns sequential seq numbers per conversation', () => {
    const { repos } = testDb();
    const c = repos.conversations.create({});
    const a = repos.messages.append({ conversationId: c.id, role: 'user', content: { blocks: [] }, status: 'complete' });
    const b = repos.messages.append({ conversationId: c.id, role: 'assistant', content: { blocks: [] }, status: 'streaming' });
    expect([a.seq, b.seq]).toEqual([1, 2]);
    expect(repos.messages.recoverInterrupted()).toBe(1);
  });

  it('dedupes notifications by key', () => {
    const { repos } = testDb();
    const n1 = repos.notifications.create({ sourceKind: 'budget', dedupeKey: 'k1', title: 'x' });
    const n2 = repos.notifications.create({ sourceKind: 'budget', dedupeKey: 'k1', title: 'x' });
    expect(n1).not.toBeNull();
    expect(n2).toBeNull();
    const now = Date.now();
    expect(repos.notifications.countOpen(now)).toBe(1);
  });

  it('builds safe FTS queries', () => {
    expect(toFtsQuery('  ')).toBeNull();
    expect(toFtsQuery('foo "bar')).toBe('"foo" "bar"*');
  });
});
