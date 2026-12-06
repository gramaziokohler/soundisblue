'use client';

/** Label text that opens a help card on hover; a dotted underline marks that help exists. */

import type { ReactNode } from 'react';
import { HoverTip } from '@/components/ui/HoverTip';
import type { HoverHelp } from '@/types/help';

interface HelpTextProps {
  /** The help card (from the doc entry of the control); without it the text is rendered as it is. */
  help?: HoverHelp;
  children: ReactNode;
}

/**
 * Wraps the text of a control's label (not the control itself) in the help card of the hover family.
 *
 * Usage: `<label><HelpText help={help('simulation.wave.fmax')}>Max frequency</HelpText></label>`
 */
export function HelpText({ help, children }: HelpTextProps) {
  if (!help) return <>{children}</>;
  return (
    <HoverTip label={help.title} help={help}>
      <span className="help-label">{children}</span>
    </HoverTip>
  );
}
