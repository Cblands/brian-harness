import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/main/db/db';
import { createRepos } from '../src/main/db/repos/index';
import { MAX_PROFILE_TOKENS, PROFILE_TEMPLATE, estimateTokens, joinProfile, profileForPrompt, splitProfile } from '../src/shared/profile';

describe('core profile', () => {
  it('splits into sections and joins back', () => {
    const md = 'intro line\n\n## Who I am\nAn engineer.\n\n## Teams\n- Payments\n- Platform\n';
    const s = splitProfile(md);
    expect(s.map((x) => x.section)).toEqual(['', 'Who I am', 'Teams']);
    expect(s[2]!.content).toBe('- Payments\n- Platform');
    expect(joinProfile(s)).toBe(md);
  });

  it('keeps repeated headings apart and leaves ### headings in their section', () => {
    const s = splitProfile('## Teams\na\n### Sub\nb\n## Teams\nc');
    expect(s.map((x) => x.section)).toEqual(['Teams', 'Teams (2)']);
    expect(s[0]!.content).toBe('a\n### Sub\nb');
  });

  it('sends nothing for the untouched template and drops hints and empty sections', () => {
    expect(profileForPrompt(PROFILE_TEMPLATE)).toBeNull();
    expect(profileForPrompt('')).toBeNull();
    const filled = PROFILE_TEMPLATE.replace('## Teams\n', '## Teams\nPlatform team.\n');
    expect(profileForPrompt(filled)).toBe('# About the user\n\n## Teams\nPlatform team.');
  });

  it('leaves no hint behind when one comment is written inside another', () => {
    const out = profileForPrompt('## Teams\nPlatform team. <!-<!-- inner -->- outer hint -->') ?? '';
    expect(out).toContain('Platform team.');
    expect(out).not.toContain('<!--');
    expect(out).not.toContain('hint');
  });

  it('seeds the template once: a profile that was cleared is still empty after a restart', () => {
    const file = join(mkdtempSync(join(tmpdir(), 'brian-profile-')), 'brian.db');
    const first = openDatabase(file);
    expect(createRepos(first).brainProfile.markdown()).toBe(PROFILE_TEMPLATE);
    createRepos(first).brainProfile.set('');
    first.close();
    const again = openDatabase(file);
    expect(createRepos(again).brainProfile.markdown()).toBe('');
    again.close();
  });

  it('estimates tokens at about four characters each', () => {
    expect(estimateTokens('x'.repeat(4 * MAX_PROFILE_TOKENS))).toBe(MAX_PROFILE_TOKENS);
    expect(estimateTokens('')).toBe(0);
  });
});
