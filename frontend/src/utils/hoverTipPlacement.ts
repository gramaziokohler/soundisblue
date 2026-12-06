/** Pure placement of a hover tip: above its trigger (below when there is no room), centred, clamped to the window. */

export interface PlacementRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface TipPosition {
  left: number;
  top: number;
}

/**
 * Where to put a tip of size `tip` for a trigger at `trigger` inside a `viewportWidth` window.
 * The tip never overlaps the trigger: `offset` px above it, or `offset` px below when the space above
 * is smaller than `margin`.
 */
export function computeTipPosition(
  trigger: PlacementRect,
  tip: Pick<PlacementRect, 'width' | 'height'>,
  viewportWidth: number,
  offset: number,
  margin: number,
): TipPosition {
  const above = trigger.top - offset - tip.height;
  const top = above >= margin ? above : trigger.top + trigger.height + offset;
  const centered = trigger.left + trigger.width / 2 - tip.width / 2;
  const left = Math.min(Math.max(centered, margin), viewportWidth - tip.width - margin);
  return { left, top };
}
