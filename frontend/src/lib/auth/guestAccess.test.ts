import { describe, expect, it } from 'vitest';
import { guestMayOpen } from '@/lib/auth/guestAccess';

describe('guestMayOpen', () => {
  it('lets a visitor see the fresh Home of a page that allows guests', () => {
    expect(guestMayOpen(true, '')).toBe(true);
    expect(guestMayOpen(true, '?utm_source=x')).toBe(true);
  });

  it('keeps the login for a project address: a project needs its owner', () => {
    expect(guestMayOpen(true, '?project=abc')).toBe(false);
  });

  it('keeps the login for every page that does not allow guests', () => {
    expect(guestMayOpen(false, '')).toBe(false);
  });
});
