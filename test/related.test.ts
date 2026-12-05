import { describe, expect, it } from 'vitest';
import { MAX_RELATED, pickRelated, relatedSection } from '../src/main/github/related';
import { byTeam } from '../src/main/github/reviewAgent';
import { testDb } from './helpers/db';

const base = { prRepo: 'acme/web-app', title: '', body: '', diff: '', byTeam: true };

describe('related repos for reviews', () => {
  it('takes the listed repos first, then listed repos the PR names, never the PR repo itself', () => {
    const picks = pickRelated({
      ...base,
      fixed: ['acme/shared-types', 'acme/web-app'],
      candidates: ['acme/web-app', 'acme/shared-types', 'acme/billing-service', 'acme/notifications', 'acme/unrelated-thing'],
      title: 'Call billing-service for invoices',
      diff: "+import { send } from '@acme/notifications';\n+fetch(`${BILLING_SERVICE_URL}`) // billing-service\n",
    });
    expect(picks).toEqual([
      { slug: 'acme/shared-types', why: 'listed' },
      { slug: 'acme/billing-service', why: 'named' },
      { slug: 'acme/notifications', why: 'named' },
    ]);
  });

  it('ignores short generic names and stops at the limit', () => {
    expect(pickRelated({ ...base, fixed: [], candidates: ['acme/api', 'acme/web', 'acme/docs'], diff: '+ call the api from the web docs' })).toEqual([]);
    const many = Array.from({ length: 8 }, (_, i) => `acme/service-${i}`);
    expect(pickRelated({ ...base, fixed: [], candidates: many, diff: many.map((s) => s.split('/')[1]).join(' ') })).toHaveLength(MAX_RELATED);
  });

  it('describes each checkout and says how to cite other repos', () => {
    const text = relatedSection([{ slug: 'acme/billing-service', dir: '/w/b', branch: 'main', head: 'abcdef1234', why: 'named' }], true);
    expect(text).toContain('- acme/billing-service at `/w/b` (main abcdef1; named in this PR)');
    expect(text).toContain('owner/repo:path:line');
    expect(relatedSection([], true)).toBe('');
  });

  it('a pull request from outside the team cannot choose what the reviewer reads, and is not quoted your other repos', () => {
    const named = {
      ...base,
      fixed: ['acme/shared-types'],
      candidates: ['acme/shared-types', 'acme/billing-core', 'acme/internal-config'],
      title: 'Small fix',
      body: 'This also affects acme/billing-core and acme/internal-config, please check their config files.',
    };
    expect(
      pickRelated(named)
        .map((p) => p.slug)
        .sort(),
    ).toEqual(['acme/billing-core', 'acme/internal-config', 'acme/shared-types']);
    // From outside: only the list you wrote for this repo.
    expect(pickRelated({ ...named, byTeam: false })).toEqual([{ slug: 'acme/shared-types', why: 'listed' }]);
    const text = relatedSection([{ slug: 'acme/shared-types', dir: '/w/s', branch: 'main', head: 'abcdef1234', why: 'listed' }], false);
    expect(text).toContain('do not quote code, configuration or any other text from these repositories');
    expect(text).not.toContain('owner/repo:path:line');
  });

  it('counts a pull request as the team’s when it is yours, its branch is in the repository, or you follow its author', () => {
    const { repos } = testDb();
    const fork = { isCrossRepository: true };
    expect(byTeam(repos, { isMine: true, authorLogin: 'me' }, fork)).toBe(true);
    expect(byTeam(repos, { isMine: false, authorLogin: 'stranger' }, { isCrossRepository: false })).toBe(true);
    expect(byTeam(repos, { isMine: false, authorLogin: 'stranger' }, fork)).toBe(false);
    // Not known to be a branch of the repository (an older gh, a fake): treated as a fork.
    expect(byTeam(repos, { isMine: false, authorLogin: 'stranger' }, {})).toBe(false);
    expect(byTeam(repos, { isMine: false, authorLogin: null }, fork)).toBe(false);
    repos.settings.set('github_teammates', JSON.stringify(['Erin']));
    repos.settings.set('github_team_members', JSON.stringify({ members: { 'acme/platform': ['sam'] } }));
    expect(byTeam(repos, { isMine: false, authorLogin: 'erin' }, fork)).toBe(true);
    expect(byTeam(repos, { isMine: false, authorLogin: 'sam' }, fork)).toBe(true);
    repos.settings.set('github_auto_teammates', '0');
    expect(byTeam(repos, { isMine: false, authorLogin: 'sam' }, fork)).toBe(false);
  });
});
