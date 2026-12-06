'use client';

/** One 24 px row of the shoebox card: chevron, label and a summary that opens a body, with actions on the right. */

import { useId, type ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';

export interface ShoeboxDisclosureProps {
  /** Group name, e.g. "Room" or "Materials". */
  label: string;
  /** One-line recap shown after the label (open or closed), e.g. "6.0 × 4.0 × 2.8 m". Truncates first. */
  summary?: ReactNode;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Controls at the right end of the row (icon buttons, a select); they never toggle the body. */
  actions?: ReactNode;
  /** Classes of the body, which always gets the collapse gap (`card-collapse-body`). */
  bodyClassName?: string;
  /** Body shown while open. */
  children: ReactNode;
}

/**
 * ShoeboxDisclosure
 *
 * The shoebox card shows each group as a single line and opens its details on demand: the toggle is a
 * real button (Enter / Space, `aria-expanded`), the summary keeps the essentials readable while closed,
 * and the actions stay reachable in both states. Colours come from classes the `.card-generated` scope
 * remaps, so the row reads on paper and on blue.
 *
 * Usage:
 * ```tsx
 * <ShoeboxDisclosure label="Room" summary="6.0 × 4.0 × 2.8 m" open={open} onOpenChange={setOpen}
 *   actions={<IconButton icon={<Eye />} label="Hide box" onClick={toggle} />}>
 *   <PositionWidget layout="inline" ... />
 * </ShoeboxDisclosure>
 * ```
 */
export function ShoeboxDisclosure({
  label,
  summary,
  open,
  onOpenChange,
  actions,
  bodyClassName = '',
  children,
}: ShoeboxDisclosureProps) {
  const bodyId = useId();
  return (
    <div className="min-w-0">
      <div className="shoebox-disclosure__head">
        <button
          type="button"
          className="shoebox-disclosure__toggle"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => onOpenChange(!open)}
        >
          <ChevronRight size={11} aria-hidden />
          <span className="shrink-0 whitespace-nowrap text-xs font-medium text-foreground">{label}</span>
          {summary != null && summary !== '' && (
            <span className="shoebox-disclosure__summary min-w-0 truncate text-xxs text-secondary-hover">{summary}</span>
          )}
        </button>
        {actions && <div className="shoebox-disclosure__actions">{actions}</div>}
      </div>
      {open && (
        <div id={bodyId} className={`card-collapse-body ${bodyClassName}`}>
          {children}
        </div>
      )}
    </div>
  );
}
