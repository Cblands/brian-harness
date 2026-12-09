import { describe, expect, it } from 'vitest';
import type { Finding } from '@shared/pipelines';
import type { ReviewThread } from '@shared/types';
import { parseAgentTail } from '../src/main/agents/runner';
import { parseCommentReview } from '../src/main/github/commentReviews';
import { parseReviewDraft } from '../src/main/github/reviews';
import { lastFencedJson, splitFencedJson } from '../src/main/lib/fencedJson';
import { findingsTable, parseApply, parseValidation } from '../src/main/pipeline/findings';

const FENCE = '```';
/** A Markdown string with a fenced code sample, as models put into JSON fields. */
const SAMPLE = `Use this:\n${FENCE}ts\nconst a = 1;\n${FENCE}\nThen run it.`;
const block = (tag: string, value: unknown) => `${FENCE}${tag}\n${JSON.stringify(value)}\n${FENCE}`;

const finding = (id: string): Finding => ({
  id,
  severity: 'should fix',
  path: 'a.ts',
  line: 1,
  body: 'b',
  verdict: 'unvalidated',
  reason: null,
  proposedFix: null,
  isNew: false,
  source: 'review',
});

describe('splitFencedJson', () => {
  it('splits a reply at its last block', () => {
    const text = `Before\n\n${block('brian-x', { a: 1 })}\n\n${block('brian-x', { a: 2 })}\nAfter`;
    const r = splitFencedJson(text, 'brian-x');
    expect(r.block).toEqual({ value: { a: 2 }, error: null });
    expect(r.doc).toBe(`Before\n\n${block('brian-x', { a: 1 })}\n\n\nAfter`);
  });

  it('leaves the reply whole without a block, or with one that never closes', () => {
    expect(splitFencedJson('  Just text.\n', 'brian-x')).toEqual({ doc: 'Just text.', block: null });
    expect(splitFencedJson(`Cut short\n${FENCE}brian-x\n{"a": 1`, 'brian-x')).toEqual({ doc: `Cut short\n${FENCE}brian-x\n{"a": 1`, block: null });
    expect(splitFencedJson(block('brian-y', { a: 1 }), 'brian-x').block).toBeNull();
  });

  it('reads JSON whose strings contain code fences', () => {
    const text = `Doc\n${block('brian-x', { note: SAMPLE })}`;
    expect(splitFencedJson(text, 'brian-x')).toEqual({ doc: 'Doc', block: { value: { note: SAMPLE }, error: null } });
    expect(lastFencedJson(text, 'brian-x')).toMatchObject({ value: { note: SAMPLE }, start: 4, end: text.length, error: null });
  });

  it('reports a block that is not JSON, without the block in the text', () => {
    const r = splitFencedJson(`Doc\n${FENCE}brian-x\nnot json\n${FENCE}`, 'brian-x');
    expect(r.doc).toBe('Doc');
    expect(r.block).toMatchObject({ value: null, error: expect.stringMatching(/JSON/) });
  });
});

describe('brian-agent tail', () => {
  it('reads a normal tail block', () => {
    expect(parseAgentTail(`Report\n\n${block('brian-agent', { needs_attention: true, summary: 'Look at this' })}\n`)).toEqual({
      needsAttention: true,
      summary: 'Look at this',
      body: 'Report',
      parseError: null,
    });
  });

  it('says so when there is no block', () => {
    expect(parseAgentTail('## Nothing to do\nAll quiet.\n')).toEqual({
      needsAttention: false,
      summary: 'Nothing to do',
      body: '## Nothing to do\nAll quiet.',
      parseError: 'The reply did not include a brian-agent block',
    });
  });

  it('says so when the block is not JSON', () => {
    expect(parseAgentTail('x\n```brian-agent\nnot json\n```').parseError).toMatch(/Could not read/);
  });

  it('reads a block whose JSON contains a fenced code sample', () => {
    expect(parseAgentTail(`Report\n${block('brian-agent', { needs_attention: false, summary: SAMPLE })}`)).toEqual({
      needsAttention: false,
      summary: SAMPLE,
      body: 'Report',
      parseError: null,
    });
  });
});

describe('brian-validation block', () => {
  it('reads a normal tail block', () => {
    const v = parseValidation(
      `Checked.\n\n${block('brian-validation', { verdicts: [{ id: 'F1', verdict: 'confirmed', reason: 'Real' }] })}`,
      [finding('F1')],
      2,
    );
    expect(v).toMatchObject({ doc: 'Checked.', parseError: null, findings: [{ id: 'F1', verdict: 'confirmed', reason: 'Real' }], added: [] });
  });

  it('says so when there is no block', () => {
    const v = parseValidation('Checked, nothing to report.', [finding('F1')], 2);
    expect(v).toMatchObject({
      doc: 'Checked, nothing to report.',
      parseError: 'The validator did not include a brian-validation block',
      findings: [{ id: 'F1', verdict: 'unvalidated' }],
      added: [],
    });
  });

  it('reads a block whose JSON contains a fenced code sample', () => {
    const v = parseValidation(
      `Checked.\n${block('brian-validation', { verdicts: [{ id: 'F1', verdict: 'modified', reason: 'Partly', fix: SAMPLE }] })}`,
      [finding('F1')],
      2,
    );
    expect(v).toMatchObject({ doc: 'Checked.', parseError: null, findings: [{ id: 'F1', verdict: 'modified', proposedFix: SAMPLE }] });
  });
});

describe('brian-apply block', () => {
  it('reads a normal tail block', () => {
    const a = parseApply(`**Summary** done\n\n${block('brian-apply', { fixed: ['F1'], skipped: [{ id: 'F2', reason: 'Out of scope' }] })}`, [
      finding('F1'),
      finding('F2'),
    ]);
    expect(a).toEqual({ doc: '**Summary** done', fixed: ['F1'], skipped: [{ id: 'F2', reason: 'Out of scope' }], parseError: null });
  });

  it('says so when there is no block', () => {
    const a = parseApply('I changed things.', [finding('F1')]);
    expect(a).toEqual({
      doc: 'I changed things.',
      fixed: [],
      skipped: [{ id: 'F1', reason: 'The agent did not say (no brian-apply block)' }],
      parseError: 'The agent did not include a brian-apply block',
    });
  });

  it('reads a block whose JSON contains a fenced code sample', () => {
    const a = parseApply(`Done.\n${block('brian-apply', { fixed: ['F1'], skipped: [{ id: 'F2', reason: SAMPLE }] })}`, [finding('F1'), finding('F2')]);
    expect(a).toEqual({ doc: 'Done.', fixed: ['F1'], skipped: [{ id: 'F2', reason: SAMPLE }], parseError: null });
  });
});

// These two keep their own parser: the first block wins there (not the last), and a closing
// fence must end its line, which already reads JSON with fenced code samples in its strings.
describe('brian-review and brian-actions blocks (own parser)', () => {
  it('read a block whose JSON contains a fenced code sample', () => {
    const draft = parseReviewDraft(`Review\n\n${block('brian-review', { event: 'COMMENT', body: SAMPLE, comments: [] })}\n`, new Map(), []);
    expect(draft).toMatchObject({ doc: 'Review', draft: { event: 'COMMENT', body: SAMPLE, parseError: null } });
    const thread: ReviewThread = { id: 't1', path: 'a.ts', line: 1, isOutdated: false, diffHunk: null, comments: [] };
    const actions = parseCommentReview(`Doc\n\n${block('brian-actions', [{ thread: 'T1', action: 'reply', reply: SAMPLE, rationale: 'r' }])}\n`, [thread]);
    expect(actions).toMatchObject({ doc: 'Doc', parseError: null, actions: [{ threadId: 't1', kind: 'reply', reply: SAMPLE }] });
  });
});

describe('the findings table in a report', () => {
  it('keeps a finding’s text in its own cell, whatever bars and backslashes it holds', () => {
    const row = findingsTable([{ ...finding('F1'), body: 'a | b \\| c \\', reason: 'x\ny' }]).split('\n')[2]!;
    expect(row).toContain('| a \\| b \\\\\\| c \\\\ | x y |');
    // A bar with an even number of backslashes before it is a cell border: five cells have six.
    expect(row.match(/(?<!\\)(?:\\\\)*\|/g)).toHaveLength(6);
  });
});
