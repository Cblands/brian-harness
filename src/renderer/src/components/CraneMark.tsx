import { useEffect, useState } from 'react';

/** The crane from the app icon (build/icon.svg), without its tile, for the title bar. */
export function CraneMark({ className = 'crane' }: { className?: string }) {
  return (
    <svg className={className} viewBox="190 225 645 530" role="img" aria-label="Brian">
      <g transform="translate(0,40)" strokeLinejoin="round" strokeWidth={2.5}>
        <polygon points="425,560 492,532 318,222" fill="#a8382a" stroke="#a8382a" />
        <polygon points="492,532 560,505 318,222" fill="#c9462f" stroke="#c9462f" />
        <polygon points="640,580 596,629 796,300" fill="#e2593f" stroke="#e2593f" />
        <polygon points="596,629 552,678 796,300" fill="#a8382a" stroke="#a8382a" />
        <polygon points="398,582 443,630 276,296" fill="#ff8b68" stroke="#ff8b68" />
        <polygon points="443,630 488,678 276,296" fill="#d9523a" stroke="#d9523a" />
        <polygon points="276,296 322,316 230,360" fill="#9a3326" stroke="#9a3326" />
        <polygon points="512,498 398,582 520,712" fill="#f26c4d" stroke="#f26c4d" />
        <polygon points="512,498 640,580 520,712" fill="#c2422d" stroke="#c2422d" />
        <polygon points="452,548 528,532 712,196" fill="#ffa184" stroke="#ffa184" />
        <polygon points="528,532 604,516 712,196" fill="#f26c4d" stroke="#f26c4d" />
      </g>
    </svg>
  );
}

const QUOTE = 'you may not have heard, but my dad is a master clock repairer';
const SHOW_MS = 5000;

/** The title-bar crane: says its line for 5 s whenever it's clicked. */
export function TitleCrane() {
  const [shown, setShown] = useState(false);
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    if (nonce === 0) return; // silent until clicked
    setShown(true);
    const t = setTimeout(() => setShown(false), SHOW_MS);
    return () => clearTimeout(t);
  }, [nonce]);
  return (
    <span className="title-crane">
      <button className="crane-button" aria-label="Brian" title="Brian" onClick={() => setNonce((n) => n + 1)}>
        <CraneMark />
      </button>
      {shown && (
        <span key={nonce} className="crane-bubble" role="status">
          {QUOTE}
        </span>
      )}
    </span>
  );
}
