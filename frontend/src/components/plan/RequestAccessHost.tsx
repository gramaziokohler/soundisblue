'use client';

/** The one "request a full account" dialog of the app, mounted by the account gate (Clerk mode, signed in). */

import { RequestAccessDialog } from '@/components/plan/RequestAccessDialog';
import { useAccountStore } from '@/store';

export function RequestAccessHost() {
  const open = useAccountStore((s) => s.requestAccessOpen);
  const close = useAccountStore((s) => s.closeRequestAccess);
  return open ? <RequestAccessDialog onClose={close} /> : null;
}
