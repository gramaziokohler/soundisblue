/**
 * Whether and how a free account can ask for a full one, from the auth mode and `GET /api/me`. Pure, so every case
 * is tested without React: `hooks/useRequestAccess.ts` reads it in components, `store/accountStore.ts` guards the
 * dialog with it.
 */

import type { AuthMode, Me } from '@/types';
import { PLAN } from '@/utils/constants';

/**
 * `available`: a free account in Clerk mode that has not asked; `sent`: its request is open; `none`: nothing to ask
 * (members, the other auth modes, the share view and the login, which have no account here).
 */
export type RequestAccessState = 'available' | 'sent' | 'none';

export function requestAccessState(authMode: AuthMode | null, me: Me | null): RequestAccessState {
  if (authMode !== 'clerk' || me === null || me.plan !== 'free') return 'none';
  return me.access_requested ? 'sent' : 'available';
}

/** The account once its request is sent (the backend tells the same on the next read). */
export function withAccessRequested(me: Me | null): Me | null {
  return me === null ? null : { ...me, access_requested: true };
}

/** The text of the action itself, or null when there is none. */
export function requestAccessActionLabel(state: RequestAccessState): string | null {
  if (state === 'available') return PLAN.REQUEST_FULL_ACCOUNT;
  if (state === 'sent') return PLAN.REQUEST_ALREADY_SENT;
  return null;
}

/** An accessible name that ends with the action: "Upload a model. Part of full accounts. Request a full account". */
export function requestAccessSuffix(name: string, state: RequestAccessState): string {
  const action = requestAccessActionLabel(state);
  return action === null ? name : `${name}. ${action}`;
}
