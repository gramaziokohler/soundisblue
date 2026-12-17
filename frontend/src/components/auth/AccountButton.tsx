'use client';

/**
 * Account entry of the scene bottom bar (Clerk mode only): the signed-in email, the account page, the administration
 * page for administrators, and Sign out. A signed-out visitor gets a "Sign up" button in its place, which goes to the
 * login page (what they typed stays: `lib/auth/guestDraft.ts`). Nothing is shown in the other modes, where the backend
 * names the user and there is no session to end. Signing out saves the open scene first; when that fails it asks
 * before going on.
 */

import { useCallback, useState } from 'react';
import { CircleUser, LogOut, Mail, Settings2, ShieldCheck } from 'lucide-react';
import { ActionMenu, type ActionMenuItem } from '@/components/ui/ActionMenu';
import { BarButton } from '@/components/ui/BarButton';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ModalShell } from '@/components/ui/ModalShell';
import { useAccountStore, useGuestStore } from '@/store';
import { ACCOUNT_PAGE, ADMIN_PAGE, AUTH } from '@/utils/constants';
import { loginUrl, ROUTES } from '@/utils/routes';

interface AccountButtonProps {
  /** Icon size of the bar's buttons. */
  iconSize: number;
}

export function AccountButton({ iconSize }: AccountButtonProps) {
  const me = useAccountStore((s) => s.me);
  const authMode = useAccountStore((s) => s.authMode);
  const isGuest = useGuestStore((s) => s.isGuest);
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const [askUnsaved, setAskUnsaved] = useState(false);
  const close = useCallback(() => setAnchor(null), []);
  const signOut = useCallback(async (skipSave: boolean) => {
    setAskUnsaved(false);
    const result = await useAccountStore.getState().logout({ skipSave });
    if (result === 'unsaved') setAskUnsaved(true);
  }, []);

  if (isGuest) {
    return (
      <BarButton
        primary
        title={AUTH.SIGN_UP_BUTTON_TITLE}
        label={AUTH.SIGN_UP_BUTTON}
        icon={<CircleUser size={iconSize} strokeWidth={2} aria-hidden="true" />}
        onClick={() => window.location.assign(loginUrl(ROUTES.APP))}
      />
    );
  }
  if (authMode !== 'clerk' || !me) return null;

  const items: ActionMenuItem[] = [
    { kind: 'action', key: 'email', label: me.email, icon: Mail, disabled: true, onSelect: () => undefined },
    {
      kind: 'action',
      key: 'account',
      label: ACCOUNT_PAGE.TITLE,
      icon: Settings2,
      onSelect: () => window.location.assign(ROUTES.ACCOUNT),
    },
    ...(me.is_admin
      ? [{
          kind: 'action' as const,
          key: 'admin',
          label: ADMIN_PAGE.TITLE,
          icon: ShieldCheck,
          onSelect: () => window.location.assign(ROUTES.ADMIN),
        }]
      : []),
    { kind: 'separator', key: 'sep' },
    {
      kind: 'action',
      key: 'sign-out',
      label: AUTH.SIGN_OUT,
      icon: LogOut,
      onSelect: () => void signOut(false),
    },
  ];

  return (
    <>
      <BarButton
        title={AUTH.ACCOUNT_TITLE}
        active={anchor !== null}
        icon={<CircleUser size={iconSize} strokeWidth={2} aria-hidden="true" />}
        onClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          setAnchor((open) => (open ? null : { x: rect.left, y: rect.top }));
        }}
      />
      {anchor && <ActionMenu x={anchor.x} y={anchor.y} items={items} onClose={close} />}
      {askUnsaved && (
        <ModalShell title={AUTH.LOGOUT_UNSAVED_TITLE} onClose={() => setAskUnsaved(false)}>
          <ConfirmDialog
            message={AUTH.LOGOUT_UNSAVED_TEXT}
            confirmLabel={AUTH.LOGOUT_UNSAVED_CONFIRM}
            variant="danger"
            onConfirm={() => void signOut(true)}
            onCancel={() => setAskUnsaved(false)}
          />
        </ModalShell>
      )}
    </>
  );
}
