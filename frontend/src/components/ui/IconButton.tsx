'use client';

/** Small square icon button (20 px) for reduce, close, stop and other card actions, on paper or on blue. */

import type { MouseEvent, ReactNode } from 'react';
import { OptionalShortcutTooltip, ariaKeyShortcuts } from '@/components/ui/ShortcutTooltip';
import type { ShortcutId } from '@/utils/constants';

export interface IconButtonProps {
  /** The icon, normally a Lucide icon: the stylesheet sizes it (12 px, stroke 2.5) and draws it in the current colour. */
  icon: ReactNode;
  /** Accessible name and tooltip, e.g. "Reduce". */
  label: string;
  onClick: (e: MouseEvent<HTMLButtonElement>) => void;
  /** Hover turns red: for actions that remove something. */
  danger?: boolean;
  /** Recolors the icon for legibility on a blue surface (generated card, run button). */
  onBlue?: boolean;
  disabled?: boolean;
  /** Keyboard shortcut: replaces the native title with a ShortcutTooltip. */
  shortcut?: ShortcutId;
}

/**
 * IconButton Component
 *
 * One icon button for every small action of a card (reduce, close, stop). It is always rendered, dimmed at
 * rest, so a title next to it never shifts on hover.
 *
 * Usage:
 * ```tsx
 * <IconButton icon={<Minus />} label="Reduce" onClick={reduce} onBlue={isGenerated} />
 * <IconButton icon={<X />} label="Remove" danger onClick={askToRemove} />
 * ```
 */
export function IconButton({ icon, label, onClick, danger = false, onBlue = false, disabled = false, shortcut }: IconButtonProps) {
  const className = ['icon-btn', danger ? 'icon-btn--danger' : '', onBlue ? 'icon-btn--on-blue' : ''].filter(Boolean).join(' ');
  const button = (
    <button
      type="button"
      className={className}
      onClick={onClick}
      disabled={disabled}
      title={shortcut ? undefined : label}
      aria-label={label}
      aria-keyshortcuts={ariaKeyShortcuts(shortcut)}
    >
      {icon}
    </button>
  );
  return <OptionalShortcutTooltip shortcut={shortcut} label={label}>{button}</OptionalShortcutTooltip>;
}
