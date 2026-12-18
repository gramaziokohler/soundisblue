import { afterEach, describe, expect, it } from 'vitest';
import { requireAccount } from '@/lib/auth/requireAccount';
import { isGuestActive, useGuestStore } from '@/store/guestStore';

afterEach(() => useGuestStore.getState().leaveGuest());

describe('requireAccount', () => {
  it('lets a signed-in account (or any other mode) through without a prompt', () => {
    expect(requireAccount()).toBe(true);
    expect(useGuestStore.getState().promptOpen).toBe(false);
  });

  it('stops a guest and opens the sign-up prompt', () => {
    useGuestStore.getState().enterGuest();

    expect(requireAccount()).toBe(false);

    expect(useGuestStore.getState().promptOpen).toBe(true);
  });

  it('closes the prompt again, and forgets everything when the guest leaves', () => {
    useGuestStore.getState().enterGuest();
    requireAccount();
    useGuestStore.getState().closeSignUpPrompt();
    expect(useGuestStore.getState().promptOpen).toBe(false);
    expect(isGuestActive()).toBe(true);

    requireAccount();
    useGuestStore.getState().leaveGuest();
    expect(isGuestActive()).toBe(false);
    expect(useGuestStore.getState().promptOpen).toBe(false);
    expect(requireAccount()).toBe(true);
  });
});
