import { chmodSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { compareVersions, fetchChannels, parseVersion, requiredClaudeVersion, toolVersions, updatePlan } from '../src/main/platform/cliTools';

describe('CLI tool versions', () => {
  it('parses each CLI version format and compares versions numerically', () => {
    expect(parseVersion('2.1.212 (Claude Code)')).toBe('2.1.212');
    expect(parseVersion('codex-cli 0.158.0')).toBe('0.158.0');
    expect(parseVersion('gh version 2.83.1 (2026-09-01)')).toBe('2.83.1');
    expect(parseVersion('git version 2.50.1 (Apple Git-155)')).toBe('2.50.1');
    expect(compareVersions('2.1.212', '2.1.280')).toBeLessThan(0);
    expect(compareVersions('2.10.0', '2.9.9')).toBeGreaterThan(0);
    expect(compareVersions('2.1', '2.1.0')).toBe(0);
  });

  it('picks the update command per install, switching Homebrew casks when the stable channel is too old', () => {
    const claude = { id: 'claude' as const, brewName: 'claude-code', otherUpdate: 'claude update' };
    const stableCask = '/opt/homebrew/Caskroom/claude-code/2.1.277/claude';
    const channels = { stable: '2.1.277', latest: '2.1.284' };
    // Stable is behind what the model needs: switch to the latest-channel cask.
    const behind = updatePlan(claude, stableCask, { version: '2.1.277', required: '2.1.280', channels });
    expect(behind.command).toBe('brew uninstall --cask claude-code && brew install --cask claude-code@latest');
    expect(behind.note).toMatch(/stable channel \(2\.1\.277\).*2\.1\.280.*claude-code@latest.*2\.1\.284/);
    // Stable is new enough: a plain upgrade does it.
    expect(updatePlan(claude, stableCask, { version: '2.1.212', required: '2.1.250', channels })).toMatchObject({
      command: 'brew upgrade --cask claude-code',
      note: null,
      channel: 'stable',
    });
    expect(updatePlan(claude, '/opt/homebrew/Caskroom/claude-code@latest/2.1.284/claude').command).toBe('brew upgrade --cask claude-code@latest');
    expect(updatePlan(claude, '/Users/x/.local/share/claude/versions/2.1.212').command).toBe('claude update');
    expect(updatePlan({ id: 'gh', brewName: 'gh', otherUpdate: 'x' }, '/opt/homebrew/Cellar/gh/2.94.0/bin/gh').command).toBe('brew upgrade gh');
  });

  it('reads channels from npm dist-tags and tolerates failures', async () => {
    const ok = (async () => new Response(JSON.stringify({ stable: '2.1.277', latest: '2.1.284', alpha: '0.1.0-alpha' }))) as unknown as typeof fetch;
    expect(await fetchChannels('@anthropic-ai/claude-code', ok)).toEqual({ stable: '2.1.277', latest: '2.1.284' });
    const down = (async () => {
      throw new Error('offline');
    }) as unknown as typeof fetch;
    expect(await fetchChannels('x', down)).toBeNull();
  });

  it('reads the required version from failures', () => {
    expect(
      requiredClaudeVersion([
        'API Error: 400 Claude Code 2.1.212 does not support this model; version 2.1.280 or newer is required.',
        'API Error: 400 Claude Code 2.1.212 does not support this model; version 2.1.250 or newer is required.',
        'unrelated',
      ]),
    ).toBe('2.1.280');
  });

  it('reports the binary Brian would run, its version, symlink target, and outdated state', async () => {
    const root = mkdtempSync(join(tmpdir(), 'brian-tools-'));
    const cask = join(root, 'Caskroom', 'claude-code', '2.1.212');
    const bin = join(root, 'bin');
    mkdirSync(cask, { recursive: true });
    mkdirSync(bin);
    const script = (out: string) => `#!/bin/sh\necho "${out}"\n`;
    writeFileSync(join(cask, 'claude'), script('2.1.212 (Claude Code)'));
    chmodSync(join(cask, 'claude'), 0o755);
    symlinkSync(join(cask, 'claude'), join(bin, 'claude'));
    writeFileSync(join(bin, 'git'), '#!/bin/sh\necho boom >&2\nexit 3\n');
    chmodSync(join(bin, 'git'), 0o755);
    const prev = process.env.BRIAN_GH_BIN;
    delete process.env.BRIAN_GH_BIN;
    try {
      const channels = (async (url: string) =>
        new Response(
          JSON.stringify(url.includes('claude-code') ? { stable: '2.1.277', latest: '2.1.284' } : { latest: '0.158.0' }),
        )) as unknown as typeof fetch;
      const tools = await toolVersions(
        `${bin}:/bin:/usr/bin`,
        ['Claude Code 2.1.212 does not support this model; version 2.1.280 or newer is required'],
        channels,
      );
      const by = Object.fromEntries(tools.map((t) => [t.id, t]));
      expect(by.claude).toMatchObject({
        path: join(bin, 'claude'),
        version: '2.1.212',
        updateCommand: 'brew uninstall --cask claude-code && brew install --cask claude-code@latest',
        outdated: true,
        requiredAtLeast: '2.1.280',
        channel: 'stable',
        stable: '2.1.277',
        latest: '2.1.284',
        newer: '2.1.277',
      });
      expect(by.claude!.realPath).toContain('Caskroom');
      expect(by.git).toMatchObject({ path: join(bin, 'git'), version: null });
      expect(by.git!.error).toContain('boom');
      expect(by.codex).toMatchObject({ path: null, error: 'Not found on PATH', install: 'brew install codex' });
      const fresh = await toolVersions(`${bin}:/bin:/usr/bin`, [], channels);
      expect(fresh.find((t) => t.id === 'claude')).toMatchObject({
        outdated: false,
        requiredAtLeast: null,
        updateCommand: 'brew upgrade --cask claude-code',
        note: null,
      });
    } finally {
      if (prev !== undefined) process.env.BRIAN_GH_BIN = prev;
    }
  });
});
