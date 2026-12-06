import { describe, expect, it } from 'vitest';
import { computeTipPosition } from '@/utils/hoverTipPlacement';

const OFFSET = 8;
const MARGIN = 8;
const VIEWPORT_WIDTH = 1000;
const TIP = { width: 100, height: 30 };

describe('computeTipPosition', () => {
  it('centres the tip above the trigger with the offset', () => {
    const pos = computeTipPosition({ left: 400, top: 200, width: 40, height: 20 }, TIP, VIEWPORT_WIDTH, OFFSET, MARGIN);
    expect(pos).toEqual({ left: 370, top: 200 - OFFSET - TIP.height });
  });

  it('flips below the trigger when there is no room above', () => {
    const pos = computeTipPosition({ left: 400, top: 10, width: 40, height: 20 }, TIP, VIEWPORT_WIDTH, OFFSET, MARGIN);
    expect(pos.top).toBe(10 + 20 + OFFSET);
  });

  it('clamps to the left and right edges of the window', () => {
    const left = computeTipPosition({ left: 0, top: 200, width: 10, height: 20 }, TIP, VIEWPORT_WIDTH, OFFSET, MARGIN);
    const right = computeTipPosition({ left: 990, top: 200, width: 10, height: 20 }, TIP, VIEWPORT_WIDTH, OFFSET, MARGIN);
    expect(left.left).toBe(MARGIN);
    expect(right.left).toBe(VIEWPORT_WIDTH - TIP.width - MARGIN);
  });
});
