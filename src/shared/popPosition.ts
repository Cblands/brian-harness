export const POP_WIDTH = 320;
const MARGIN = 8;

/**
 * Where the picker goes: under the ▾ button, its right edge on the button's when that fits, else
 * shifted to stay inside the window; above the button when there's no room below. Fixed to the
 * window, so scrolling areas and table cells can't clip it.
 */
export function popPosition(
  anchor: { left: number; right: number; top: number; bottom: number },
  view: { width: number; height: number },
  height: number,
): { left: number; top: number } {
  const left = Math.min(Math.max(anchor.right - POP_WIDTH, MARGIN), Math.max(MARGIN, view.width - POP_WIDTH - MARGIN));
  const below = anchor.bottom + 4;
  const top = below + height + MARGIN > view.height && anchor.top - 4 - height >= MARGIN ? anchor.top - 4 - height : below;
  return { left, top };
}
