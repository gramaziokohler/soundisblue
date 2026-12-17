'use client';

/**
 * "Request a full account" for a free account, wherever it meets a lock and on its account page: a button that opens
 * the one shared dialog, or, once the request was sent, a plain line that says so. Renders nothing for members,
 * outside Clerk mode and in the share view.
 */

import { PLAN } from '@/utils/constants';
import { useRequestAccess } from '@/hooks/useRequestAccess';

export interface RequestAccessButtonProps {
  /** `button`: a secondary button; `chip`: a small outlined pill; `inline`: a link inside a sentence. */
  variant?: 'button' | 'chip' | 'inline';
  className?: string;
}

const VARIANT_CLASS = { button: 'btn-secondary', chip: 'bubble-chip', inline: 'request-access-link' } as const;

/**
 * Usage:
 * ```tsx
 * <RequestAccessButton />
 * <PlanLockNote feature="simulation" />  // already ends with <RequestAccessButton variant="inline" />
 * ```
 */
export function RequestAccessButton({ variant = 'button', className = '' }: RequestAccessButtonProps) {
  const request = useRequestAccess();
  if (request.state === 'none') return null;
  if (request.state === 'sent') {
    return <span className={`request-access-sent ${className}`}>{variant === 'inline' ? PLAN.REQUEST_SENT_SHORT : request.label}</span>;
  }
  return (
    <button type="button" className={`${VARIANT_CLASS[variant]} ${className}`} onClick={request.open}>
      {request.label}
    </button>
  );
}
