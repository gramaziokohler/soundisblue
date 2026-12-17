'use client';

/**
 * Delete account: says what is removed and how long backups keep it, asks for the email typed out, then
 * `DELETE /api/me`. A login older than 10 minutes is refused: the user signs in again and comes back here.
 */

import { useId, useState } from 'react';
import { Notice } from '@/components/ui/Notice';
import { confirmsEmail, deletionOutcome, type DeletionOutcome } from '@/lib/auth/accountDeletion';
import { authApi } from '@/services/authApi';
import { useAccountStore } from '@/store';
import { ACCOUNT_PAGE, AUTH, FORM_FIELD_CLASS } from '@/utils/constants';
import { loginUrl, ROUTES } from '@/utils/routes';

export interface DeleteAccountProps {
  email: string;
}

/**
 * Sign out of the old login, then sign in again and come back to the account page. Clerk goes to the login page
 * itself once it signed out (its default would be the landing page); only without Clerk does the page go there.
 */
async function signInAgain(): Promise<void> {
  const signOut = useAccountStore.getState().clerkSignOut;
  const redirectUrl = loginUrl(ROUTES.ACCOUNT);
  try {
    if (signOut) {
      await signOut({ redirectUrl });
      return;
    }
  } catch (error) {
    console.warn('[account] Clerk sign-out failed:', error);
  }
  window.location.assign(redirectUrl);
}

/**
 * Usage:
 * ```tsx
 * <DeleteAccount email={me.email} />
 * ```
 */
export function DeleteAccount({ email }: DeleteAccountProps) {
  const fieldId = useId();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<DeletionOutcome | null>(null);

  const remove = async () => {
    setBusy(true);
    setOutcome(null);
    let error: unknown = null;
    try {
      await authApi.deleteAccount();
    } catch (err) {
      error = err;
    }
    const next = deletionOutcome(error);
    setOutcome(next);
    if (next.kind === 'started') {
      await useAccountStore.getState().logout();
      return;
    }
    setBusy(false);
  };

  return (
    <div className="card-stack">
      <p className="doc-body">{ACCOUNT_PAGE.DELETE_TEXT}</p>
      <p className="doc-body">
        {ACCOUNT_PAGE.DELETE_BACKUPS} {ACCOUNT_PAGE.DELETE_EXPORT_FIRST}
      </p>
      <p className="doc-body">{ACCOUNT_PAGE.DELETE_KEPT}</p>
      <label htmlFor={fieldId} className="doc-small">
        {ACCOUNT_PAGE.DELETE_CONFIRM_LABEL}
      </label>
      <input
        id={fieldId}
        type="email"
        autoComplete="off"
        className={FORM_FIELD_CLASS}
        value={typed}
        placeholder={email}
        onChange={(e) => setTyped(e.target.value)}
      />
      <div aria-live="polite">
        {outcome?.kind === 'started' && <Notice type="info" message={ACCOUNT_PAGE.DELETE_STARTED} />}
        {outcome?.kind === 'failed' && <Notice type="error" message={outcome.message} />}
        {outcome?.kind === 'sign-in-again' && (
          <div className="card-stack">
            <Notice type="warning" message={ACCOUNT_PAGE.DELETE_NOT_FRESH} />
            <button type="button" className="btn-secondary site-page__button" onClick={() => void signInAgain()}>
              {AUTH.SIGN_IN_AGAIN}
            </button>
          </div>
        )}
      </div>
      <button
        type="button"
        className="btn-primary site-page__button site-page__button--danger"
        disabled={busy || !confirmsEmail(typed, email)}
        onClick={() => void remove()}
      >
        {busy ? ACCOUNT_PAGE.DELETING : ACCOUNT_PAGE.DELETE_BUTTON}
      </button>
    </div>
  );
}
