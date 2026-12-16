import { describe, expect, it } from 'vitest';
import { confirmsEmail, deletionOutcome } from '@/lib/auth/accountDeletion';
import { ApiError } from '@/utils/api-error';
import { ACCOUNT_PAGE } from '@/utils/constants';

describe('deletionOutcome', () => {
  it('202: the deletion started', () => {
    expect(deletionOutcome(null)).toEqual({ kind: 'started' });
  });

  it('403 login_not_fresh: sign in again', () => {
    expect(deletionOutcome(new ApiError('Sign in again.', 403, 'login_not_fresh'))).toEqual({ kind: 'sign-in-again' });
  });

  it('another refusal shows the text of the server', () => {
    expect(deletionOutcome(new ApiError('Account is blocked.', 403, 'blocked'))).toEqual({
      kind: 'failed',
      message: 'Account is blocked.',
    });
    expect(deletionOutcome(new ApiError('Too many requests.', 429, 'rate_limited'))).toEqual({
      kind: 'failed',
      message: 'Too many requests.',
    });
    expect(deletionOutcome(new ApiError('Delete the account failed (HTTP 500)', 500))).toEqual({
      kind: 'failed',
      message: 'Delete the account failed (HTTP 500)',
    });
  });

  it('no answer, or an unexpected error: the generic text', () => {
    expect(deletionOutcome(new ApiError('Failed to fetch', null))).toEqual({
      kind: 'failed',
      message: ACCOUNT_PAGE.DELETE_FAILED,
    });
    expect(deletionOutcome(new Error('boom'))).toEqual({ kind: 'failed', message: ACCOUNT_PAGE.DELETE_FAILED });
  });
});

describe('confirmsEmail', () => {
  it('ignores case and outer spaces', () => {
    expect(confirmsEmail('  Ana@Example.com ', 'ana@example.com')).toBe(true);
  });

  it('refuses another address or an empty one', () => {
    expect(confirmsEmail('ana@example.org', 'ana@example.com')).toBe(false);
    expect(confirmsEmail('', '')).toBe(false);
  });
});
