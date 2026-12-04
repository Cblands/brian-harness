import { describe, expect, it } from 'vitest';
import { POP_WIDTH, popPosition } from '../src/shared/popPosition';

const view = { width: 1000, height: 760 };
const at = (left: number, top: number) => ({ left, right: left + 24, top, bottom: top + 28 });

describe('picker placement', () => {
  it('opens under the button, right edges aligned, when that fits', () => {
    expect(popPosition(at(800, 100), view, 180)).toEqual({ left: 824 - POP_WIDTH, top: 132 });
  });

  it('shifts right instead of leaving the window on the left (the drawer case)', () => {
    expect(popPosition(at(20, 300), view, 180).left).toBe(8);
  });

  it('stays inside the right edge and opens above the button near the bottom', () => {
    const p = popPosition(at(990, 700), view, 180);
    expect(p.left + POP_WIDTH).toBeLessThanOrEqual(992);
    expect(p.top).toBe(700 - 4 - 180);
  });
});
