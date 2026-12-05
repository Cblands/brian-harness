import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { errorHint } from '@shared/errorHints';
import { GhClient, GhError, describeGhCall, ghFailureMessage } from '../src/main/github/client';

const search = (q: string, after?: string) => [
  'api',
  'graphql',
  '-f',
  'query=query($q: String!) { search(type: ISSUE, query: $q) { nodes { id } } }',
  '-f',
  `q=${q}`,
  '-F',
  'first=20',
  ...(after ? ['-f', `after=${after}`] : []),
];

describe('gh failure messages', () => {
  it('describe the call without the GraphQL query', () => {
    expect(describeGhCall(search('is:pr is:open archived:false review-requested:someone', 'Y3Vy'))).toBe(
      'GitHub search "review-requested:someone" (a later page)',
    );
    expect(
      describeGhCall([
        'api',
        'graphql',
        '-f',
        'query=query($ids: [ID!]!) { nodes(ids: $ids) { ... on PullRequest { id reviewThreads(first: 100) { nodes { isResolved } } } } }',
        '-f',
        'ids[]=A',
        '-f',
        'ids[]=B',
      ]),
    ).toBe('unresolved-comment counts (2 PRs)');
    expect(describeGhCall(['api', 'user', '--jq', '.login'])).toBe('gh api user');
    expect(describeGhCall(['pr', 'diff', 'https://github.com/o/r/pull/5', '--color', 'never'])).toBe('gh pr diff https://github.com/o/r/pull/5');
  });

  it('say why: timeout, gh stderr, or exit code; never the command line', () => {
    const args = search('is:pr is:open archived:false review-requested:me', 'Y3Vy');
    const timeout = ghFailureMessage(args, { killed: true, signal: 'SIGTERM', code: null }, '', '');
    expect(timeout).toBe('GitHub search "review-requested:me" (a later page): GitHub didn\'t answer within 60 s');
    expect(ghFailureMessage(args, { code: 1 }, '', 'HTTP 502: Bad Gateway (https://api.github.com/graphql)\n')).toBe(
      'GitHub search "review-requested:me" (a later page): HTTP 502: Bad Gateway (https://api.github.com/graphql)',
    );
    expect(ghFailureMessage(args, { code: 3 }, '', '')).toBe('GitHub search "review-requested:me" (a later page): gh exited with code 3 and no message');
    expect(timeout).not.toContain('query(');
    expect(errorHint(timeout)).toMatch(/smaller pages/);
    expect(errorHint('The review agent did not finish within 30 minutes')).toBe('It timed out. Retry.');
  });

  it('a timed-out search page is retried with a smaller page size', async () => {
    const calls: string[] = [];
    const gh = new GhClient(
      async () => '',
      async (args) => {
        const first = args[args.indexOf('-F') + 1]!;
        calls.push(first);
        if (first === 'first=20') throw new GhError('other', 'GitHub search "x": GitHub didn\'t answer within 60 s');
        return JSON.stringify({ data: { search: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [] } } });
      },
    );
    await gh.searchPrs('is:pr is:open x');
    expect(calls).toEqual(['first=20', 'first=10']);
  });
});

describe('gh subprocess errors', () => {
  const prev = { bin: process.env.BRIAN_GH_BIN, test: process.env.BRIAN_TEST };
  afterEach(() => {
    if (prev.bin === undefined) delete process.env.BRIAN_GH_BIN;
    else process.env.BRIAN_GH_BIN = prev.bin;
    if (prev.test === undefined) delete process.env.BRIAN_TEST;
    else process.env.BRIAN_TEST = prev.test;
  });
  it('a failing gh reports its stderr, not "Command failed: <command line>"', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'brian-gh-'));
    const bin = join(dir, 'gh');
    writeFileSync(bin, '#!/bin/sh\necho "HTTP 504: Gateway Timeout (https://api.github.com/graphql)" >&2\nexit 1\n');
    chmodSync(bin, 0o755);
    process.env.BRIAN_TEST = '1'; // the switch is read only in a test run
    process.env.BRIAN_GH_BIN = bin;
    const gh = new GhClient(async () => process.env.PATH ?? '');
    const err = await gh.searchPrs('is:pr is:open archived:false author:me').catch((e: unknown) => e as Error);
    expect(err).toBeInstanceOf(GhError);
    expect((err as Error).message).toBe('GitHub search "author:me": HTTP 504: Gateway Timeout (https://api.github.com/graphql)');
  });
});
