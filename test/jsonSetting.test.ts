import { describe, expect, it } from 'vitest';
import { readJsonSetting } from '../src/main/lib/jsonSetting';

const settings = (values: Record<string, string | null | undefined>) => ({ get: (key: string) => values[key] });

describe('readJsonSetting', () => {
  it('returns the stored value parsed', () => {
    expect(readJsonSetting(settings({ k: '["a","b"]' }), 'k', [] as string[])).toEqual(['a', 'b']);
    expect(readJsonSetting(settings({ k: '{"enabled":false}' }), 'k', { enabled: true })).toEqual({ enabled: false });
  });

  it('returns the fallback for a missing, empty or unparseable value', () => {
    const fallback = ['x'];
    expect(readJsonSetting(settings({}), 'k', fallback)).toBe(fallback);
    expect(readJsonSetting(settings({ k: null }), 'k', fallback)).toBe(fallback);
    expect(readJsonSetting(settings({ k: '' }), 'k', fallback)).toBe(fallback);
    expect(readJsonSetting(settings({ k: '{"a":' }), 'k', fallback)).toBe(fallback);
    expect(readJsonSetting(settings({ k: 'not json' }), 'k', fallback)).toBe(fallback);
  });

  it('leaves the shape to the caller: valid JSON is returned as stored, even null', () => {
    expect(readJsonSetting<unknown>(settings({ k: 'null' }), 'k', [])).toBeNull();
    expect(readJsonSetting<unknown>(settings({ k: '{"a":1}' }), 'k', [])).toEqual({ a: 1 });
    expect(readJsonSetting<unknown>(settings({ k: '0' }), 'k', 5)).toBe(0);
  });
});
