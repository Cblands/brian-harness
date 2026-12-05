import { describe, expect, it } from 'vitest';
import { parseBlocks, sameBlock } from '@shared/markdownBlocks';

const DOC = [
  '# Title',
  'A paragraph with `code`',
  'on two lines.',
  '',
  '- one',
  '- two',
  '',
  '1. first',
  '2. second',
  '',
  '```ts',
  'const a = 1;',
  '',
  '# not a heading',
  '```',
  '',
  'Before the table',
  '| Name | Value |',
  '| --- | --- |',
  '| alpha | 1 |',
  '| beta | 2 |',
  '',
  '* starred',
  '## End',
  'Last words.',
].join('\n');

describe('parseBlocks', () => {
  it('reads headings, paragraphs, lists, code and tables', () => {
    expect(parseBlocks(DOC)).toEqual([
      { kind: 'heading', level: 1, text: 'Title' },
      { kind: 'p', text: 'A paragraph with `code`\non two lines.' },
      { kind: 'ul', items: ['one', 'two'] },
      { kind: 'ol', items: ['first', 'second'] },
      { kind: 'code', lang: 'ts', text: 'const a = 1;\n\n# not a heading' },
      { kind: 'p', text: 'Before the table' },
      {
        kind: 'table',
        header: ['Name', 'Value'],
        rows: [
          ['alpha', '1'],
          ['beta', '2'],
        ],
      },
      { kind: 'ul', items: ['starred'] },
      { kind: 'heading', level: 2, text: 'End' },
      { kind: 'p', text: 'Last words.' },
    ]);
  });

  it('keeps an unclosed code fence as code, so a streaming reply shows it as it arrives', () => {
    expect(parseBlocks('```sh\nnpm test')).toEqual([{ kind: 'code', lang: 'sh', text: 'npm test' }]);
  });

  // The thread renders a block again only when it changed, which pays off while a reply streams in:
  // text added at the end changes the last two blocks of a parse at most. (Two, because a line that
  // is still arriving is a paragraph of its own until it turns out to be the next item of a list.)
  it('leaves every block but the last two unchanged when text is added at the end', () => {
    const whole = parseBlocks(DOC);
    for (let n = 1; n <= DOC.length; n++) {
      const part = parseBlocks(DOC.slice(0, n));
      const settled = part.slice(0, -2);
      const moved = settled.findIndex((b, i) => !whole[i] || !sameBlock(b, whole[i]));
      expect(moved, `after ${n} characters: ${JSON.stringify(settled[moved])}`).toBe(-1);
    }
  });
});

describe('sameBlock', () => {
  it('compares by content, not by identity', () => {
    const [a] = parseBlocks('- one\n- two');
    const [b] = parseBlocks('- one\n- two');
    const [c] = parseBlocks('- one\n- two\n- three');
    const [d] = parseBlocks('1. one\n2. two');
    expect(sameBlock(a!, b!)).toBe(true);
    expect(sameBlock(a!, c!)).toBe(false);
    expect(sameBlock(a!, d!)).toBe(false);
  });

  it('tells apart tables that differ in one cell, and code that differs in language', () => {
    const table = (v: string) => parseBlocks(`| a | b |\n| --- | --- |\n| 1 | ${v} |`)[0]!;
    expect(sameBlock(table('2'), table('2'))).toBe(true);
    expect(sameBlock(table('2'), table('3'))).toBe(false);
    expect(sameBlock(parseBlocks('```ts\nx\n```')[0]!, parseBlocks('```js\nx\n```')[0]!)).toBe(false);
    expect(sameBlock(parseBlocks('# x')[0]!, parseBlocks('## x')[0]!)).toBe(false);
  });
});
