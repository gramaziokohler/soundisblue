/** Hook for every control that sends a free account to "Request a full account". */

import { useCanEdit } from '@/hooks/useCanEdit';
import { requestAccessActionLabel, requestAccessState, type RequestAccessState } from '@/lib/plan/requestAccess';
import { useAccountStore } from '@/store';

export interface RequestAccess {
  /** `none` for members, outside Clerk mode and in the read-only share view, which never offers the request. */
  state: RequestAccessState;
  /** "Request a full account" or "Request sent: we will reply by email"; null when `state` is `none`. */
  label: string | null;
  /** Opens the one shared dialog; does nothing unless `state` is `available`. */
  open: () => void;
}

/**
 * Usage:
 * ```tsx
 * const request = useRequestAccess();
 * <button onClick={request.open}>{request.label}</button>
 * ```
 */
export function useRequestAccess(): RequestAccess {
  const canEdit = useCanEdit();
  const authMode = useAccountStore((s) => s.authMode);
  const me = useAccountStore((s) => s.me);
  const open = useAccountStore((s) => s.openRequestAccess);
  const state = canEdit ? requestAccessState(authMode, me) : 'none';
  return { state, label: requestAccessActionLabel(state), open };
}
