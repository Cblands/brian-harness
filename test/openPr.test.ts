import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { Executor } from '../src/main/autonomy/proposals';
import { pullRequestFields, registerOpenPrOrigin } from '../src/main/code/openPr';

describe('github.open_pr with more than one feature behind it', () => {
  it('sends an action to the feature whose record it names, and refuses one that names neither', async () => {
    let executor: Executor<unknown> | null = null;
    const queue = { register: (e: Executor<never>) => void (executor = e as unknown as Executor<unknown>) };
    const ran: string[] = [];
    const origin = (key: 'fixId' | 'workId', tag: string = key) =>
      registerOpenPrOrigin(queue as never, {
        key,
        schema: z.object({ [key]: z.string().min(1), ...pullRequestFields }) as z.ZodType<Record<string, string>>,
        target: () => null,
        run: async (a) => (ran.push(`${tag}:${a[key]}`), { url: `https://github.com/acme/web/pull/${ran.length}` }),
        describe: (_a, url) => `${key} opened ${url}`,
        report: () => void ran.push(`report:${key}`),
      });
    origin('fixId');
    origin('workId');
    const pull = { repo: 'acme/web', sha: 'a'.repeat(40), branch: 'b', base: 'main', title: 't', body: '' };
    const e = executor! as Executor<unknown>;
    const fix = e.schema.parse({ fixId: 'F1', ...pull });
    const work = e.schema.parse({ workId: 'W1', ...pull });
    const ctx = { proposalId: 'P', actor: 'user' as const, job: null as never };
    expect(await e.run(fix, ctx)).toEqual({ url: 'https://github.com/acme/web/pull/1' });
    expect(await e.run(work, ctx)).toEqual({ url: 'https://github.com/acme/web/pull/2' });
    expect(ran).toEqual(['fixId:F1', 'workId:W1']);
    expect(e.describe!(work, { url: 'u' })).toBe('workId opened u');
    e.report!({ action: fix } as never, { error: null, text: '' });
    expect(ran.at(-1)).toBe('report:fixId');
    expect(() => e.schema.parse(pull)).toThrow();
    expect(() => e.schema.parse({ workId: 'W1', ...pull, sha: 'main' })).toThrow();
    // Registering a feature again replaces it: the first registration no longer answers.
    origin('workId', 'again');
    await (executor! as Executor<unknown>).run(work, ctx);
    expect(ran.at(-1)).toBe('again:W1');
  });
});
