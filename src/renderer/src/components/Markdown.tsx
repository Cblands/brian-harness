import { Fragment, memo, useMemo, type ReactNode } from 'react';
import { parseBlocks, sameBlock, type Block } from '@shared/markdownBlocks';

/**
 * Minimal, injection-safe Markdown: fenced code, headings, bullet/numbered lists,
 * paragraphs, inline code, bold and links. Everything renders as React text nodes.
 *
 * A streaming reply sends its whole text again about 33 times a second. The text is parsed once
 * per change, and a block that did not change is not rendered again, so the rendering per batch
 * is that of the last block or two and not of the whole reply.
 */
export const Markdown = memo(function Markdown({ text, streaming = false }: { text: string; streaming?: boolean }) {
  const blocks = useMemo(() => parseBlocks(text), [text]);
  return (
    <div className={`md${streaming ? ' cursor' : ''}`}>
      {blocks.map((b, i) => (
        <MdBlock key={i} block={b} />
      ))}
    </div>
  );
});

const MdBlock = memo(
  function MdBlock({ block: b }: { block: Block }) {
    switch (b.kind) {
      case 'code':
        return (
          <pre data-lang={b.lang || undefined}>
            <code>{b.text}</code>
          </pre>
        );
      case 'heading':
        return b.level === 1 ? <h1>{inline(b.text)}</h1> : b.level === 2 ? <h2>{inline(b.text)}</h2> : <h3>{inline(b.text)}</h3>;
      case 'ul':
        return (
          <ul>
            {b.items.map((it, j) => (
              <li key={j}>{inline(it)}</li>
            ))}
          </ul>
        );
      case 'table':
        return (
          <table className="md-table">
            <thead>
              <tr>
                {b.header.map((c, j) => (
                  <th key={j}>{inline(c)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, j) => (
                <tr key={j}>
                  {b.header.map((_, k) => (
                    <td key={k}>{inline(r[k] ?? '')}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        );
      case 'ol':
        return (
          <ol>
            {b.items.map((it, j) => (
              <li key={j}>{inline(it)}</li>
            ))}
          </ol>
        );
      default:
        return <p>{withBreaks(b.text)}</p>;
    }
  },
  (a, b) => sameBlock(a.block, b.block),
);

function withBreaks(text: string): ReactNode {
  return text.split('\n').map((l, i) => (
    <Fragment key={i}>
      {i > 0 && <br />}
      {inline(l)}
    </Fragment>
  ));
}

function inline(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const re = /(`[^`]+`)|(\*\*[^*]+\*\*)|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let k = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) nodes.push(text.slice(last, m.index));
    if (m[1]) nodes.push(<code key={k++}>{m[1].slice(1, -1)}</code>);
    else if (m[2]) nodes.push(<strong key={k++}>{m[2].slice(2, -2)}</strong>);
    else if (m[3] && m[4])
      nodes.push(
        <a key={k++} href={m[4]} target="_blank" rel="noreferrer">
          {m[3]}
        </a>,
      );
    last = re.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}
