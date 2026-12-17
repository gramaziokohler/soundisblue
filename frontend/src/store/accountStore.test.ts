import { beforeEach, describe, expect, it } from 'vitest';
import { useAccountStore } from '@/store/accountStore'; // not the barrel: it loads the 3D viewer
import type { Me } from '@/types';

const me = (over: Partial<Me> = {}): Me => ({
  email: 'a@example.com',
  user_id: 'u1',
  display_name: null,
  plan: 'free',
  status: 'active',
  is_admin: false,
  auth_mode: 'clerk',
  terms_accepted: true,
  generations: { used: 3, limit: 3, running: false },
  ...over,
});

const store = () => useAccountStore.getState();

describe('the request for a full account', () => {
  beforeEach(() => {
    useAccountStore.setState({ me: null, authMode: null, requestAccessOpen: false });
  });

  it('opens and closes from anywhere for a free account in Clerk mode', () => {
    useAccountStore.setState({ me: me(), authMode: 'clerk' });
    store().openRequestAccess();
    expect(store().requestAccessOpen).toBe(true);
    store().closeRequestAccess();
    expect(store().requestAccessOpen).toBe(false);
  });

  it('does not open for a member, outside Clerk mode, in the share view or when already sent', () => {
    for (const [mode, account] of [
      ['clerk', me({ plan: 'member', generations: null })],
      ['dev', me()],
      ['clerk', null],
      ['clerk', me({ access_requested: true })],
    ] as const) {
      useAccountStore.setState({ me: account, authMode: mode });
      store().openRequestAccess();
      expect(store().requestAccessOpen).toBe(false);
    }
  });

  it('remembers a sent request in the account, keeping the dialog open for its answer', () => {
    useAccountStore.setState({ me: me(), authMode: 'clerk' });
    store().openRequestAccess();
    store().markAccessRequested();
    expect(store().me?.access_requested).toBe(true);
    expect(store().requestAccessOpen).toBe(true);
  });

  it('ignores a sent request without an account', () => {
    store().markAccessRequested();
    expect(store().me).toBeNull();
  });
});
