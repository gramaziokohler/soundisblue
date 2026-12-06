'use client';

/** Small square icon button (20 px) for reduce, close, stop and other card actions, on paper or on blue. */

import type { MouseEvent, ReactNode } from 'react';
import { HoverTip, ariaKeyShortcuts } from '@/components/ui/HoverTip';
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
  /**
   * Toggle state: when true the icon takes the emphasis colour (`text-blue-text`: blue on paper, the accent
   * yellow inside a generated card) at full opacity (unless disabled), and the button reports `aria-pressed`.
   * Leave it undefined for a plain action button.
   */
  active?: boolean;
  /** Keyboard shortcut: shown as keycaps in the hover tip. */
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
 * <IconButton icon={shown ? <Eye /> : <EyeOff />} label="Show box" active={shown} onClick={toggle} />
 * ```
 */
export function IconButton({ icon, label, onClick, danger = false, onBlue = false, disabled = false, active, shortcut }: IconButtonProps) {
  // `!` beats the unlayered `.icon-btn` / `.icon-btn--on-blue` colour and opacity rules.
  const className = [
    'icon-btn',
    danger ? 'icon-btn--danger' : '',
    onBlue ? 'icon-btn--on-blue' : '',
    active ? '!text-blue-text enabled:!opacity-100' : '',
  ].filter(Boolean).join(' ');
  const button = (
    <button
      type="button"
      className={className}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-pressed={active}
      aria-keyshortcuts={ariaKeyShortcuts(shortcut)}
    >
      {icon}
    </button>
  );
  return <HoverTip label={label} shortcut={shortcut}>{button}</HoverTip>;
}
