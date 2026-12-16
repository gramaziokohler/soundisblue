/**
 * What the account page does after `DELETE /api/me`: the deletion started (sign out), the login is too old (sign in
 * again and come back), or it failed (say why). Pure, so every answer is tested.
 */

import { ApiError } from '@/utils/api-error';
import { ACCOUNT_PAGE } from '@/utils/constants';

export type DeletionOutcome =
  | { kind: 'started' }
  | { kind: 'sign-in-again' }
  | { kind: 'failed'; message: string };

const LOGIN_NOT_FRESH = 'login_not_fresh';

/** `error` is null when the request was accepted (202). */
export function deletionOutcome(error: unknown): DeletionOutcome {
  if (error === null) return { kind: 'started' };
  if (error instanceof ApiError && error.code === LOGIN_NOT_FRESH) return { kind: 'sign-in-again' };
  // A refusal of the server is a text for the user; no answer at all is not.
  if (error instanceof ApiError && error.status !== null) return { kind: 'failed', message: error.message };
  return { kind: 'failed', message: ACCOUNT_PAGE.DELETE_FAILED };
}

/** The typed confirmation matches the account's email (case and outer spaces ignored). */
export function confirmsEmail(typed: string, email: string): boolean {
  return typed.trim().toLowerCase() === email.trim().toLowerCase() && email.trim() !== '';
}
