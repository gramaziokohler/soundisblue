import { describe, expect, it } from 'vitest';
import {
  requestAccessActionLabel,
  requestAccessState,
  requestAccessSuffix,
  withAccessRequested,
} from '@/lib/plan/requestAccess';
import type { Me } from '@/types';
import { PLAN } from '@/utils/constants';

const me = (over: Partial<Me> = {}): Me => ({
  email: 'a@example.com',
  user_id: 'u1',
  display_name: null,
  plan: 'free',
  status: 'active',
  is_admin: false,
  auth_mode: 'clerk',
  terms_accepted: true,
  generations: { used: 1, limit: 3, running: false },
  ...over,
});

describe('requestAccessState', () => {
  it('offers the request to a free account that has not asked', () => {
    expect(requestAccessState('clerk', me())).toBe('available');
    expect(requestAccessState('clerk', me({ access_requested: false }))).toBe('available');
  });

  it('says the request is sent once the backend reports it open', () => {
    expect(requestAccessState('clerk', me({ access_requested: true }))).toBe('sent');
  });

  it('offers nothing to a member, outside Clerk mode or without an account (the share view)', () => {
    expect(requestAccessState('clerk', me({ plan: 'member', generations: null, access_requested: true }))).toBe('none');
    expect(requestAccessState('dev', me())).toBe('none');
    expect(requestAccessState('cloudflare', me())).toBe('none');
    expect(requestAccessState('clerk', null)).toBe('none');
    expect(requestAccessState(null, null)).toBe('none');
  });
});

describe('withAccessRequested', () => {
  it('marks the account without changing anything else', () => {
    const before = me();
    const after = withAccessRequested(before);
    expect(after).toEqual({ ...before, access_requested: true });
    expect(after).not.toBe(before);
    expect(before.access_requested).toBeUndefined();
  });

  it('keeps no account as no account', () => {
    expect(withAccessRequested(null)).toBeNull();
  });
});

describe('what a control says', () => {
  it('names the action, or that it was sent', () => {
    expect(requestAccessActionLabel('available')).toBe(PLAN.REQUEST_FULL_ACCOUNT);
    expect(requestAccessActionLabel('sent')).toBe(PLAN.REQUEST_ALREADY_SENT);
    expect(requestAccessActionLabel('none')).toBeNull();
  });

  it('ends the accessible name of a locked control with it', () => {
    expect(requestAccessSuffix('Upload a model. Part of full accounts', 'available')).toBe(
      'Upload a model. Part of full accounts. Request a full account',
    );
    expect(requestAccessSuffix('Upload a model', 'sent')).toBe(`Upload a model. ${PLAN.REQUEST_ALREADY_SENT}`);
    expect(requestAccessSuffix('Upload a model', 'none')).toBe('Upload a model');
  });
});
