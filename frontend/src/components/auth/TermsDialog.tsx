'use client';

/** First login: the terms of use and the privacy notice must be accepted before the app opens. */

import { useState } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ModalShell } from '@/components/ui/ModalShell';
import { Notice } from '@/components/ui/Notice';
import { authApi } from '@/services/authApi';
import { AUTH } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

interface TermsDialogProps {
  /** Called once the backend has recorded the acceptance. */
  onAccepted: () => void;
}

/** Closing it without accepting leaves the app for the landing page: nothing opens without the terms. */
export function TermsDialog({ onAccepted }: TermsDialogProps) {
  const [isSaving, setIsSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const leave = () => window.location.assign(ROUTES.HOME);

  const accept = async () => {
    setIsSaving(true);
    setFailed(false);
    try {
      await authApi.acceptTerms();
      onAccepted();
    } catch (error) {
      console.warn('[account] accepting the terms failed:', error);
      setFailed(true);
      setIsSaving(false);
    }
  };

  return (
    <ModalShell title={AUTH.TERMS_TITLE} onClose={leave}>
      <ConfirmDialog
        confirmLabel={AUTH.TERMS_ACCEPT}
        cancelLabel={AUTH.HOME}
        disabled={isSaving}
        onConfirm={() => void accept()}
        onCancel={leave}
      >
        <div className="card-stack">
          <p className="text-xs text-foreground">{AUTH.TERMS_TEXT}</p>
          <p className="text-xs">
            <a className="text-blue-text underline" href={ROUTES.TERMS} target="_blank" rel="noopener noreferrer">
              {AUTH.TERMS_LINK}
            </a>
            {' · '}
            <a className="text-blue-text underline" href={ROUTES.PRIVACY} target="_blank" rel="noopener noreferrer">
              {AUTH.PRIVACY_LINK}
            </a>
          </p>
          {failed && <Notice type="error" message={AUTH.TERMS_FAILED} />}
        </div>
      </ConfirmDialog>
    </ModalShell>
  );
}
