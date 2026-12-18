'use client';

/** Composer chip with a main click area and a trailing button (×, undo) that shows only on hover and keyboard focus. */

import type { MouseEvent, ReactNode } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';

export interface ContextChipProps {
  /** Content of the main click area. */
  children: ReactNode;
  /** Hover tip of the main click area. */
  title: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  onDoubleClick?: () => void;
  /** The main area opens a menu (it stays a toggle while the menu is open). */
  hasMenu?: boolean;
  menuOpen?: boolean;
  /** Filled in the primary tint (a value is set); off = a neutral chip. */
  on?: boolean;
  /** Dashed border: something that will be redone on send. */
  dashed?: boolean;
  /** Accessible name and tip of the trailing button. */
  trailingLabel: string;
  onTrailing: () => void;
  /** Content of the trailing button (× by default). */
  trailingIcon?: ReactNode;
}

/**
 * ContextChip Component
 *
 * A `bubble-chip` split in a main button and a trailing button (× to remove, ↺ to undo). The trailing button is
 * hidden until the chip is hovered or holds keyboard focus, and always visible on touch screens (see
 * `.bubble-chip--context` in globals.css).
 *
 * Usage:
 * ```tsx
 * <ContextChip title="Image" onClick={open} trailingLabel="Remove image" onTrailing={remove} on>room.png</ContextChip>
 * ```
 */
export function ContextChip({
  children,
  title,
  onClick,
  onDoubleClick,
  hasMenu = false,
  menuOpen = false,
  on = true,
  dashed = false,
  trailingLabel,
  onTrailing,
  trailingIcon = '×',
}: ContextChipProps) {
  const classes = ['bubble-chip', 'bubble-chip--split', 'bubble-chip--context', on ? 'bubble-chip--on' : '', dashed ? 'bubble-chip--dashed' : '']
    .filter(Boolean)
    .join(' ');
  return (
    <span className={classes}>
      <HoverTip label={title}>
        <button
          type="button"
          className="bubble-chip__main"
          onClick={onClick}
          onDoubleClick={onDoubleClick}
          // The marker keeps the open menu's outside-click handler from closing it before this click toggles it.
          {...(hasMenu ? { 'data-nested-menu': '', 'aria-haspopup': 'menu' as const, 'aria-expanded': menuOpen } : {})}
        >
          {children}
        </button>
      </HoverTip>
      <HoverTip label={trailingLabel}>
        <button type="button" className="bubble-chip__remove" onClick={onTrailing} aria-label={trailingLabel}>
          {trailingIcon}
        </button>
      </HoverTip>
    </span>
  );
}
