'use client';

/** "Request access": a free account asks the administrator for a full account (`POST /api/access-request`). */

import { useId, useState } from 'react';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ModalShell } from '@/components/ui/ModalShell';
import { Notice } from '@/components/ui/Notice';
import { authApi } from '@/services/authApi';
import { ApiError } from '@/utils/api-error';
import { FORM_FIELD_CLASS, PLAN } from '@/utils/constants';

export interface RequestAccessDialogProps {
  onClose: () => void;
}

/**
 * One open request per user: sending again is accepted and changes nothing, so the dialog never says "already sent".
 *
 * Usage:
 * ```tsx
 * {asking && <RequestAccessDialog onClose={() => setAsking(false)} />}
 * ```
 */
export function RequestAccessDialog({ onClose }: RequestAccessDialogProps) {
  const fieldId = useId();
  const [message, setMessage] = useState('');
  const [state, setState] = useState<'editing' | 'sending' | 'sent'>('editing');
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setState('sending');
    setError(null);
    try {
      await authApi.requestAccess(message.trim());
      setState('sent');
    } catch (err) {
      console.warn('[plan] access request failed:', err);
      setError(err instanceof ApiError && err.status !== null ? err.message : PLAN.REQUEST_FAILED);
      setState('editing');
    }
  };

  return (
    <ModalShell title={PLAN.REQUEST_TITLE} onClose={onClose}>
      {state === 'sent' ? (
        <div className="card-stack" role="status" aria-live="polite">
          <Notice type="success" message={PLAN.REQUEST_SENT} />
          <button type="button" className="btn-secondary" onClick={onClose}>
            Close
          </button>
        </div>
      ) : (
        <ConfirmDialog
          confirmLabel={PLAN.REQUEST_SEND}
          disabled={state === 'sending'}
          onConfirm={() => void send()}
          onCancel={onClose}
        >
          <div className="card-stack">
            <label htmlFor={fieldId} className="text-xs text-foreground">
              {PLAN.REQUEST_TEXT}
            </label>
            <textarea
              id={fieldId}
              className={FORM_FIELD_CLASS}
              rows={4}
              maxLength={PLAN.REQUEST_MAX_CHARS}
              placeholder={PLAN.REQUEST_PLACEHOLDER}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
            />
            {error && <Notice type="error" message={error} />}
          </div>
        </ConfirmDialog>
      )}
    </ModalShell>
  );
}
