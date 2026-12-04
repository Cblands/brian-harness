import { describe, expect, it } from 'vitest';
import { MAX_RELATED, pickRelated, relatedSection } from '../src/main/github/related';

const base = { prRepo: 'acme/web-app', title: '', body: '', diff: '' };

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
    const text = relatedSection([{ slug: 'acme/billing-service', dir: '/w/b', branch: 'main', head: 'abcdef1234', why: 'named' }]);
    expect(text).toContain('- acme/billing-service at `/w/b` (main abcdef1; named in this PR)');
    expect(text).toContain('owner/repo:path:line');
    expect(relatedSection([])).toBe('');
  });
});
