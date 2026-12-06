import { describe, expect, it } from 'vitest';
import { computeMenuPlacement, computeSideMenuPlacement } from '@/utils/menuPlacement';

const GAP = 4;
const MARGIN = 8;
const VIEWPORT = 800;
const MAX = 580;
const TALL_MAX = 760;

const place = (triggerTop: number, triggerBottom: number, menuHeight: number, viewportHeight = VIEWPORT, maxHeight = MAX) =>
  computeMenuPlacement({ triggerTop, triggerBottom, menuHeight, maxHeight, viewportHeight, gap: GAP, margin: MARGIN });

describe('computeMenuPlacement', () => {
  it('opens below the trigger when the menu fits there', () => {
    expect(place(100, 128, 400)).toEqual({ top: 128 + GAP, maxHeight: MAX, side: 'below' });
  });

  it('opens above when there is no room below but enough above', () => {
    const p = place(750, 778, 580);
    expect(p.side).toBe('above');
    expect(p.top).toBe(750 - GAP - 580);
  });

  it('shifts the menu inside the viewport when neither side has room, picking the roomier side', () => {
    // Trigger 400-428: 360 px below, 388 above, menu 580: above is roomier, its ideal top is off screen.
    const p = place(400, 428, 580);
    expect(p.side).toBe('above');
    expect(p.top).toBe(MARGIN);
    expect(p.top + 580).toBeLessThanOrEqual(VIEWPORT - MARGIN);
  });

  it('shifts a menu taller than the room below up so its bottom keeps the margin', () => {
    const p = place(300, 328, 700, VIEWPORT, TALL_MAX);
    expect(p.side).toBe('below');
    expect(p.top).toBe(VIEWPORT - MARGIN - 700);
  });

  it('lets the shifted menu overlap the trigger', () => {
    const p = place(380, 408, 700, VIEWPORT, TALL_MAX);
    expect(p.top).toBeGreaterThanOrEqual(MARGIN);
    expect(p.top + 700).toBeLessThanOrEqual(VIEWPORT - MARGIN);
    expect(p.top < 408 && p.top + 700 > 380).toBe(true);
  });

  it('takes the lower side on a tie', () => {
    expect(place(386, 414, 700, VIEWPORT, TALL_MAX).side).toBe('below');
  });

  it('caps the height to the viewport when the viewport is shorter than the menu', () => {
    const p = place(100, 128, 580, 400);
    expect(p.maxHeight).toBe(400 - 2 * MARGIN);
    expect(p.top).toBe(MARGIN);
  });

  it('uses the content height, not the cap, when the content is shorter', () => {
    const p = place(100, 128, 150);
    expect(p.top).toBe(128 + GAP);
    expect(p.maxHeight).toBe(MAX);
  });

  it('never returns a negative cap for a degenerate viewport', () => {
    const p = place(0, 10, 300, 10);
    expect(p.maxHeight).toBe(0);
    expect(p.top).toBe(MARGIN);
  });
});

describe('computeSideMenuPlacement', () => {
  const side = (anchorLeft: number, anchorRight: number, viewportWidth = 1600, triggerBottom = 700, menuHeight = 435) =>
    computeSideMenuPlacement({
      anchorLeft, anchorRight, triggerBottom, menuWidth: 340, menuHeight, maxHeight: 435,
      viewportWidth, viewportHeight: VIEWPORT, gap: GAP, margin: MARGIN,
    });

  it('opens on the right of a panel in the left half of the screen', () => {
    expect(side(200, 660)).toMatchObject({ side: 'right', left: 660 + GAP });
  });

  it('opens on the left of a panel in the right half of the screen', () => {
    expect(side(1000, 1460)).toMatchObject({ side: 'left', left: 1000 - GAP - 340 });
  });

  it('lines its bottom up with the trigger and stays inside the viewport', () => {
    expect(side(200, 660)?.top).toBe(700 - 435);
    expect(side(200, 660, 1600, 200)?.top).toBe(MARGIN);
  });

  it('returns null when neither side is wide enough', () => {
    expect(side(100, 700, 800)).toBeNull();
  });
});
