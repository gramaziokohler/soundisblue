/** Pure vertical placement of a tall popover menu (CardSelect with custom content): a side of the trigger, shifted to stay on screen. */

export interface MenuPlacementInput {
  /** Trigger edges in viewport px. */
  triggerTop: number;
  triggerBottom: number;
  /** The menu's current rendered height. */
  menuHeight: number;
  /** The menu's own height cap (before the viewport limits it). */
  maxHeight: number;
  viewportHeight: number;
  /** Space between trigger and menu when they do not overlap. */
  gap: number;
  /** Space kept between the menu and the viewport edges. */
  margin: number;
}

export interface MenuPlacement {
  /** `top` of the fixed menu (viewport px). */
  top: number;
  /** `max-height` to give the menu: its own cap, or the viewport minus both margins when that is smaller. */
  maxHeight: number;
  side: 'below' | 'above';
}

/**
 * Below the trigger when the menu fits there, else above when it fits there, else the side with more room.
 * A menu that fits on neither side is shifted along the screen so it stays fully inside the margins (it may
 * cover the trigger). Only a viewport shorter than the menu caps its height.
 */
export function computeMenuPlacement(input: MenuPlacementInput): MenuPlacement {
  const { triggerTop, triggerBottom, menuHeight, maxHeight, viewportHeight, gap, margin } = input;
  const cap = Math.max(0, Math.min(maxHeight, viewportHeight - 2 * margin));
  const height = Math.min(menuHeight, cap);
  const roomBelow = viewportHeight - margin - (triggerBottom + gap);
  const roomAbove = triggerTop - gap - margin;

  let side: MenuPlacement['side'];
  if (roomBelow >= height) side = 'below';
  else if (roomAbove >= height) side = 'above';
  else side = roomBelow >= roomAbove ? 'below' : 'above';

  const idealTop = side === 'below' ? triggerBottom + gap : triggerTop - gap - height;
  const lowest = Math.max(margin, viewportHeight - margin - height);
  const top = Math.min(Math.max(idealTop, margin), lowest);
  return { top, maxHeight: cap, side };
}
