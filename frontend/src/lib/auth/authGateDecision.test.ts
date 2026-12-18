import { describe, expect, it } from 'vitest';
import { decideGate, type Answer, type GateState } from '@/lib/auth/authGateDecision';
import type { Me } from '@/types';

const ME: Me = {
  email: 'a@example.com',
  user_id: 'u1',
  display_name: null,
  plan: 'free',
  status: 'active',
  is_admin: false,
  auth_mode: 'clerk',
  terms_accepted: true,
};

const signedOut: Answer<Me> = { kind: 'refused', status: 401, code: 'signed_out' };

function clerk(overrides: Partial<GateState> = {}): GateState {
  return {
    config: { kind: 'ok', value: 'clerk' },
    clerkLoaded: true,
    clerkSignedIn: true,
    cookieMatches: true,
    me: null,
    exchange: null,
    guestAllowed: false,
    ...overrides,
  };
}

describe('decideGate', () => {
  it('waits for the auth config, and opens at once in the other modes', () => {
    expect(decideGate(clerk({ config: null }))).toEqual({ kind: 'wait' });
    expect(decideGate(clerk({ config: { kind: 'ok', value: 'cloudflare' } }))).toEqual({ kind: 'open' });
    expect(decideGate(clerk({ config: { kind: 'ok', value: 'dev' } }))).toEqual({ kind: 'open' });
  });

  it('says so when the server cannot be reached', () => {
    expect(decideGate(clerk({ config: { kind: 'unreachable' } }))).toEqual({ kind: 'problem', problem: 'unreachable' });
    expect(decideGate(clerk({ me: { kind: 'unreachable' } }))).toEqual({ kind: 'problem', problem: 'unreachable' });
  });

  it('waits for Clerk, then asks who is signed in', () => {
    expect(decideGate(clerk({ clerkLoaded: false }))).toEqual({ kind: 'wait' });
    expect(decideGate(clerk())).toEqual({ kind: 'load-me' });
  });

  it('opens for a signed-in account that accepted the terms', () => {
    expect(decideGate(clerk({ me: { kind: 'ok', value: ME } }))).toEqual({ kind: 'open' });
  });

  it('opens for a first login too: the terms are a notice over the app, not a step before it', () => {
    const me = { ...ME, terms_accepted: false };
    expect(decideGate(clerk({ me: { kind: 'ok', value: me } }))).toEqual({ kind: 'open' });
  });

  it('exchanges the Clerk token once when our cookie expired', () => {
    expect(decideGate(clerk({ me: signedOut }))).toEqual({ kind: 'exchange' });
    expect(decideGate(clerk({ me: signedOut, exchange: { kind: 'ok', value: null } }))).toEqual({
      kind: 'problem',
      problem: 'refused',
    });
  });

  it('sends a visitor without a Clerk session to the login', () => {
    expect(decideGate(clerk({ me: signedOut, clerkSignedIn: false }))).toEqual({ kind: 'login' });
  });

  it('shows the app to a signed-out visitor where guests are allowed, and sends them to the login elsewhere', () => {
    const visitor = { clerkSignedIn: false, me: signedOut };
    expect(decideGate(clerk({ ...visitor, guestAllowed: true }))).toEqual({ kind: 'guest' });
    expect(decideGate(clerk({ ...visitor, guestAllowed: false }))).toEqual({ kind: 'login' });
  });

  it('waits for Clerk before it decides a visitor is a guest', () => {
    expect(decideGate(clerk({ clerkLoaded: false, clerkSignedIn: false, guestAllowed: true }))).toEqual({
      kind: 'wait',
    });
  });

  it('runs the normal flow once a guest signs in', () => {
    expect(decideGate(clerk({ guestAllowed: true, cookieMatches: false }))).toEqual({ kind: 'exchange' });
    expect(decideGate(clerk({ guestAllowed: true }))).toEqual({ kind: 'load-me' });
    expect(decideGate(clerk({ guestAllowed: true, me: { kind: 'ok', value: ME } }))).toEqual({ kind: 'open' });
  });

  it('never makes a guest of a visitor in the other auth modes', () => {
    expect(decideGate(clerk({ config: { kind: 'ok', value: 'dev' }, clerkSignedIn: false, guestAllowed: true }))).toEqual({
      kind: 'open',
    });
  });

  it('never opens the account of a cookie left by another login', () => {
    const leftover = { me: { kind: 'ok', value: ME } as const, cookieMatches: false };
    expect(decideGate(clerk(leftover))).toEqual({ kind: 'exchange' });
    expect(decideGate(clerk({ ...leftover, clerkSignedIn: false }))).toEqual({ kind: 'login' });
    // A guest page never reads the leftover cookie either: it is a visitor, not that account.
    expect(decideGate(clerk({ ...leftover, clerkSignedIn: false, guestAllowed: true }))).toEqual({ kind: 'guest' });
    expect(decideGate(clerk({ ...leftover, exchange: { kind: 'unreachable' } }))).toEqual({
      kind: 'problem',
      problem: 'unreachable',
    });
    expect(decideGate(clerk({ cookieMatches: false, exchange: { kind: 'ok', value: null } }))).toEqual({
      kind: 'load-me',
    });
  });

  it.each([
    ['email_unverified', 403],
    ['email_in_use', 409],
    ['email_not_allowed', 403],
    ['network_signup_limit', 429],
    ['rate_limited', 429],
    ['blocked', 403],
    ['deleting', 403],
  ] as const)('explains a refused exchange (%s)', (code, status) => {
    const state = clerk({ me: signedOut, exchange: { kind: 'refused', status, code } });
    expect(decideGate(state)).toEqual({ kind: 'problem', problem: code });
  });

  it('explains a blocked or deleted account', () => {
    expect(decideGate(clerk({ me: { kind: 'refused', status: 403, code: 'blocked' } }))).toEqual({
      kind: 'problem',
      problem: 'blocked',
    });
    expect(decideGate(clerk({ me: { kind: 'ok', value: { ...ME, status: 'deleting' } } }))).toEqual({
      kind: 'problem',
      problem: 'deleting',
    });
  });

  it('treats a server error as unreachable and anything else as a refusal', () => {
    expect(decideGate(clerk({ me: { kind: 'refused', status: 502, code: null } }))).toEqual({
      kind: 'problem',
      problem: 'unreachable',
    });
    expect(decideGate(clerk({ me: { kind: 'refused', status: 403, code: 'bad_origin' } }))).toEqual({
      kind: 'problem',
      problem: 'refused',
    });
  });
});
