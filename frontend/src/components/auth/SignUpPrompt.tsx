'use client';

/**
 * "Create a free account": the small prompt a signed-out visitor gets when an action needs the server (sending a scene,
 * uploading a model, saving…). "Sign up" and "Sign in" both go to the login page, which continues into sign-up for a
 * new address; it returns to the app (`/`), where the prompt typed in the composer is still there. Escape, Cancel and a
 * click outside close it. Mounted once by the guest gate.
 *
 * Usage:
 * ```tsx
 * <SignUpPrompt />
 * ```
 */

import { ModalShell } from '@/components/ui/ModalShell';
import { useGuestStore } from '@/store';
import { AUTH } from '@/utils/constants';
import { loginUrl, ROUTES } from '@/utils/routes';

const goToLogin = () => window.location.assign(loginUrl(ROUTES.APP));

export function SignUpPrompt() {
  const open = useGuestStore((s) => s.promptOpen);
  const close = useGuestStore((s) => s.closeSignUpPrompt);
  if (!open) return null;
  return (
    <ModalShell title={AUTH.SIGN_UP_PROMPT_TITLE} onClose={close} width="22rem">
      <div className="card-stack">
        <p className="text-xs text-foreground">{AUTH.SIGN_UP_PROMPT_TEXT}</p>
        <p className="text-[10px] text-secondary-hover">
          {AUTH.SIGN_UP_PROMPT_TERMS_BEFORE}
          <a href={ROUTES.TERMS} target="_blank" rel="noopener noreferrer" className="underline">
            {AUTH.TERMS_LINK}
          </a>
          {AUTH.TERMS_NOTICE_BETWEEN}
          <a href={ROUTES.PRIVACY} target="_blank" rel="noopener noreferrer" className="underline">
            {AUTH.PRIVACY_LINK}
          </a>
          {AUTH.TERMS_NOTICE_AFTER}
        </p>
        <div className="flex gap-2">
          <button type="button" className="btn-secondary flex-1" onClick={close}>
            {AUTH.SIGN_UP_PROMPT_CANCEL}
          </button>
          <button type="button" className="btn-secondary flex-1" onClick={goToLogin}>
            {AUTH.SIGN_UP_PROMPT_SIGN_IN}
          </button>
          {/* autoFocus: Enter signs up; the dialog is the visitor's whole attention. */}
          <button type="button" className="btn-primary flex-1" onClick={goToLogin} autoFocus>
            {AUTH.SIGN_UP_PROMPT_SIGN_UP}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
