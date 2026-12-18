'use client';

/**
 * First login: a small notice over the open app says that using Sound is blue means accepting the terms of use and
 * the privacy notice. It never blocks the app. As soon as it shows, the acceptance is recorded (once per page
 * load) and the account store is told, so the next load does not show it again; "OK" or Escape hides it.
 *
 * Usage:
 * ```tsx
 * <TermsNotice />
 * ```
 */

import { useEffect, useState } from 'react';
import { Notice } from '@/components/ui/Notice';
import { createTermsRecorder } from '@/lib/auth/termsAcceptance';
import { authApi } from '@/services/authApi';
import { useAccountStore } from '@/store';
import { AUTH } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

/** One per page load: a remount or React strict mode never sends a second request. */
const recordAcceptance = createTermsRecorder({
  accept: () => authApi.acceptTerms(),
  onRecorded: () => {
    const { me, setMe } = useAccountStore.getState();
    if (me) setMe({ ...me, terms_accepted: true });
  },
  warn: (message, error) => console.warn(message, error),
});

export function TermsNotice() {
  const needed = useAccountStore((state) => state.me !== null && !state.me.terms_accepted);
  // Stays up after the acceptance is recorded (the store then says accepted) until it is dismissed.
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (!needed) return;
    setVisible(true);
    void recordAcceptance();
  }, [needed]);

  useEffect(() => {
    if (!visible) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setVisible(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [visible]);

  if (!visible) return null;
  return (
    <div className="auth-terms-notice" role="status" aria-live="polite">
      <Notice
        type="info"
        message={
          <>
            {AUTH.TERMS_NOTICE_BEFORE}
            <a href={ROUTES.TERMS} target="_blank" rel="noopener noreferrer">
              {AUTH.TERMS_LINK}
            </a>
            {AUTH.TERMS_NOTICE_BETWEEN}
            <a href={ROUTES.PRIVACY} target="_blank" rel="noopener noreferrer">
              {AUTH.PRIVACY_LINK}
            </a>
            {AUTH.TERMS_NOTICE_AFTER}{' '}
            <button type="button" className="auth-terms-notice__ok" onClick={() => setVisible(false)}>
              {AUTH.TERMS_NOTICE_OK}
            </button>
          </>
        }
      />
    </div>
  );
}
