'use client';

/**
 * Share view: "Make your own" (the landing page in a new tab, also from inside an iframe) and "Report" (a small
 * dialog that posts to the public report route). In the bottom bar's right group, beside the tour button, so they
 * never cover the player. Loads nothing of the login.
 */

import { useId, useState } from 'react';
import { Flag, Sparkles } from 'lucide-react';
import { BarButton } from '@/components/ui/BarButton';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ModalShell } from '@/components/ui/ModalShell';
import { Notice } from '@/components/ui/Notice';
import { apiService } from '@/services/api';
import { useShareViewStore } from '@/store';
import type { ShareReportReason } from '@/types';
import { ApiError } from '@/utils/api-error';
import { ADMIN_PAGE, FORM_FIELD_CLASS, SHARE_ACTIONS } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

const TOO_MANY_REQUESTS = 429;
const REASONS = Object.keys(ADMIN_PAGE.REPORT_REASONS) as ShareReportReason[];

function ReportDialog({ shareId, onClose }: { shareId: string; onClose: () => void }) {
  const detailsId = useId();
  const [reason, setReason] = useState<ShareReportReason>('other');
  const [details, setDetails] = useState('');
  const [state, setState] = useState<'editing' | 'sending' | 'sent'>('editing');
  const [error, setError] = useState<string | null>(null);

  const send = async () => {
    setState('sending');
    setError(null);
    try {
      await apiService.reportShare(shareId, reason, details.trim());
      setState('sent');
    } catch (err) {
      console.warn('[share] report failed:', err);
      setError(err instanceof ApiError && err.status === TOO_MANY_REQUESTS ? SHARE_ACTIONS.REPORT_TOO_MANY : SHARE_ACTIONS.REPORT_FAILED);
      setState('editing');
    }
  };

  return (
    <ModalShell title={SHARE_ACTIONS.REPORT_TITLE} onClose={onClose}>
      {state === 'sent' ? (
        <div className="card-stack" role="status" aria-live="polite">
          <Notice type="success" message={SHARE_ACTIONS.REPORT_SENT} />
          <button type="button" className="btn-secondary" onClick={onClose}>
            {ADMIN_PAGE.CLOSE}
          </button>
        </div>
      ) : (
        <ConfirmDialog
          confirmLabel={SHARE_ACTIONS.REPORT_SEND}
          disabled={state === 'sending'}
          onConfirm={() => void send()}
          onCancel={onClose}
        >
          <div className="card-stack">
            <p className="text-xs text-foreground">{SHARE_ACTIONS.REPORT_TEXT}</p>
            <fieldset className="flex flex-col gap-1 border-0 p-0 m-0">
              <legend className="text-xs text-secondary-hover">{SHARE_ACTIONS.REPORT_REASON}</legend>
              {REASONS.map((value) => (
                <label key={value} className="flex items-center gap-2 text-xs text-foreground">
                  <input
                    type="radio"
                    name="share-report-reason"
                    value={value}
                    checked={reason === value}
                    onChange={() => setReason(value)}
                  />
                  {ADMIN_PAGE.REPORT_REASONS[value]}
                </label>
              ))}
            </fieldset>
            <label htmlFor={detailsId} className="text-xs text-secondary-hover">
              {SHARE_ACTIONS.REPORT_DETAILS}
            </label>
            <textarea
              id={detailsId}
              className={FORM_FIELD_CLASS}
              rows={3}
              maxLength={SHARE_ACTIONS.REPORT_MAX_CHARS}
              value={details}
              onChange={(e) => setDetails(e.target.value)}
            />
            <div aria-live="polite">{error && <Notice type="error" message={error} />}</div>
          </div>
        </ConfirmDialog>
      )}
    </ModalShell>
  );
}

export interface ShareActionsProps {
  /** Icon size of the bar's buttons. */
  iconSize: number;
}

/**
 * Usage (SceneBottomBar, share view only):
 * ```tsx
 * {!canEdit && <ShareActions iconSize={ICON} />}
 * ```
 */
export function ShareActions({ iconSize }: ShareActionsProps) {
  const shareId = useShareViewStore((s) => s.shareId);
  const [reporting, setReporting] = useState(false);
  if (!shareId) return null;

  return (
    <>
      <a
        className="bar-btn"
        href={ROUTES.HOME}
        target="_blank"
        rel="noopener noreferrer"
        title={SHARE_ACTIONS.MAKE_YOUR_OWN_TITLE}
      >
        <Sparkles size={iconSize} strokeWidth={2} aria-hidden="true" />
        <span>{SHARE_ACTIONS.MAKE_YOUR_OWN}</span>
      </a>
      <BarButton
        title={SHARE_ACTIONS.REPORT_TITLE}
        label={SHARE_ACTIONS.REPORT}
        active={reporting}
        icon={<Flag size={iconSize} strokeWidth={2} aria-hidden="true" />}
        onClick={() => setReporting(true)}
      />
      {reporting && <ReportDialog shareId={shareId} onClose={() => setReporting(false)} />}
    </>
  );
}
