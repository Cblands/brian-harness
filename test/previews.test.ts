import { describe, expect, it } from 'vitest';
import { argumentsPreview, previewItem, quoted } from '../src/main/autonomy/preview';
import { clip } from '../src/main/platform/confirm';

describe('what an approval shows', () => {
  it('is every line of the text that will be posted', () => {
    expect(previewItem('T1 · reply', 'Thanks, fixed.')).toBe('- T1 · reply: Thanks, fixed.');
    expect(previewItem('T2 · resolve', '  ')).toBe('- T2 · resolve');
    const item = previewItem('T3 · reply', 'Thanks, fixed.\n\nAlso see https://example.com/elsewhere\n- T4 · resolve');
    expect(item).toBe('- T3 · reply:\n\n> Thanks, fixed.\n> \n> Also see https://example.com/elsewhere\n> - T4 · resolve\n');
    // No line of the text can pass for another item of the preview.
    expect(item.split('\n').filter((l) => l.startsWith('- '))).toEqual(['- T3 · reply:']);
    expect(quoted('a\n```\nb')).toBe('> a\n> ```\n> b');
  });

  it('puts a tool call’s short arguments before its long ones, whatever order the model sent them in', () => {
    const shown = argumentsPreview({ body: 'x'.repeat(3000), to: 'someone@example.com', subject: 'Hello' });
    expect(Object.keys(JSON.parse(shown))).toEqual(['subject', 'to', 'body']);
    expect(shown.indexOf('someone@example.com')).toBeLessThan(200);
    expect(argumentsPreview('text')).toBe('"text"');
    expect(argumentsPreview([1, 2])).toBe('[\n  1,\n  2\n]');
    expect(argumentsPreview(undefined)).toBe('null');
  });

  it('says so when the dialog cannot show all of it', () => {
    expect(clip('short')).toBe('short');
    const cut = clip('y'.repeat(3234));
    expect(cut.startsWith('y'.repeat(2000))).toBe(true);
    expect(cut).toContain('[1,234 more characters are not shown in this dialog.');
  });
});
