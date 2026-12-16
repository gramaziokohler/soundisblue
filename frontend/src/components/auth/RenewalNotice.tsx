'use client';

/**
 * A small notice at the top of the app while the login could not be renewed for a temporary reason (offline, the
 * server busy, Clerk down) and is tried again. It never blocks the app and goes away once a renewal works.
 *
 * Usage:
 * ```tsx
 * <RenewalNotice />
 * ```
 */

import { useSyncExternalStore } from 'react';
import { Notice } from '@/components/ui/Notice';
import { sessionRenewal } from '@/services/sessionRenewal';
import { AUTH } from '@/utils/constants';

const subscribe = (listener: () => void) => sessionRenewal.subscribe(listener);
const isRetrying = () => sessionRenewal.status === 'retrying';
const notOnServer = () => false;

export function RenewalNotice() {
  const retrying = useSyncExternalStore(subscribe, isRetrying, notOnServer);
  if (!retrying) return null;
  return (
    <div className="auth-renewal-notice" role="status" aria-live="polite">
      <Notice type="warning" message={AUTH.RENEW_RETRYING} />
    </div>
  );
}
