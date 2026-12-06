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

export interface SideMenuPlacementInput {
  /** Horizontal edges (viewport px) of the element the menu sits beside, e.g. a floating panel. */
  anchorLeft: number;
  anchorRight: number;
  /** Bottom edge of the trigger: the menu's bottom lines up with it when the screen allows. */
  triggerBottom: number;
  menuWidth: number;
  menuHeight: number;
  maxHeight: number;
  viewportWidth: number;
  viewportHeight: number;
  gap: number;
  margin: number;
}

export interface SideMenuPlacement {
  left: number;
  top: number;
  maxHeight: number;
  side: 'right' | 'left';
}

/**
 * Beside an element instead of over it: on the side with more room when the menu fits there, else on
 * the other side when it fits there. Returns null when neither side is wide enough (the caller then
 * places the menu above or below its trigger). Vertically the menu's bottom follows the trigger's,
 * shifted to stay inside the margins.
 */
export function computeSideMenuPlacement(input: SideMenuPlacementInput): SideMenuPlacement | null {
  const { anchorLeft, anchorRight, triggerBottom, menuWidth, menuHeight, maxHeight, viewportWidth, viewportHeight, gap, margin } = input;
  const roomRight = viewportWidth - margin - (anchorRight + gap);
  const roomLeft = anchorLeft - gap - margin;
  const preferred: SideMenuPlacement['side'] = roomRight >= roomLeft ? 'right' : 'left';
  const fits = (side: SideMenuPlacement['side']) => (side === 'right' ? roomRight : roomLeft) >= menuWidth;
  const side = fits(preferred) ? preferred : preferred === 'right' ? 'left' : 'right';
  if (!fits(side)) return null;

  const cap = Math.max(0, Math.min(maxHeight, viewportHeight - 2 * margin));
  const height = Math.min(menuHeight, cap);
  const lowest = Math.max(margin, viewportHeight - margin - height);
  return {
    left: side === 'right' ? anchorRight + gap : anchorLeft - gap - menuWidth,
    top: Math.min(Math.max(triggerBottom - height, margin), lowest),
    maxHeight: cap,
    side,
  };
}
