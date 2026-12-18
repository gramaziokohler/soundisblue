import { describe, expect, it } from 'vitest';
import { clearAccountStateForGuest, clearPreviousAccount, PER_USER_STORAGE_KEYS } from '@/lib/auth/accountSwitch';
import { AUTH, STORAGE_KEYS } from '@/utils/constants';
import { COLOR_THEME_STORAGE_KEY } from '@/utils/color-theme';

class MemoryStorage {
  readonly items = new Map<string, string>();
  getItem(key: string): string | null {
    return this.items.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.items.set(key, value);
  }
  removeItem(key: string): void {
    this.items.delete(key);
  }
}

function filled(): MemoryStorage {
  const storage = new MemoryStorage();
  for (const key of PER_USER_STORAGE_KEYS) storage.setItem(key, 'x');
  storage.setItem(COLOR_THEME_STORAGE_KEY, 'dark');
  return storage;
}

describe('clearPreviousAccount', () => {
  it('clears every per-user key when another account signs in, and keeps the theme', () => {
    const local = filled();
    const session = filled();
    local.setItem(AUTH.LAST_USER_STORAGE_KEY, 'alice');

    expect(clearPreviousAccount('bob', [local, session])).toBe(true);

    for (const key of PER_USER_STORAGE_KEYS) {
      expect(local.getItem(key)).toBeNull();
      expect(session.getItem(key)).toBeNull();
    }
    expect(local.getItem(COLOR_THEME_STORAGE_KEY)).toBe('dark');
    expect(local.getItem(AUTH.LAST_USER_STORAGE_KEY)).toBe('bob');
  });

  it('keeps everything for the same account', () => {
    const local = filled();
    local.setItem(AUTH.LAST_USER_STORAGE_KEY, 'alice');
    expect(clearPreviousAccount('alice', [local])).toBe(false);
    expect(local.getItem(STORAGE_KEYS.INFLIGHT_JOBS)).toBe('x');
  });

  it('keeps everything on the first login of this browser and remembers the account', () => {
    const local = filled();
    expect(clearPreviousAccount('alice', [local])).toBe(false);
    expect(local.getItem(STORAGE_KEYS.UI_STATE)).toBe('x');
    expect(local.getItem(AUTH.LAST_USER_STORAGE_KEY)).toBe('alice');
  });

  it('lists the persisted stores, in-flight jobs and the bug report draft', () => {
    expect(PER_USER_STORAGE_KEYS).toEqual(
      expect.arrayContaining([
        'soundisblue-ui-state',
        'soundisblue-cardflow-state',
        'soundisblue-audio-controls',
        'soundisblue-right-sidebar',
        'soundisblue-inflight-jobs',
        'soundisblue-bug-report-draft',
        'soundisblue-seen-model-revisions',
      ]),
    );
    expect(PER_USER_STORAGE_KEYS).not.toContain(COLOR_THEME_STORAGE_KEY);
  });
});

describe('clearAccountStateForGuest', () => {
  it('removes what the last account left behind, and leaves the last-user key as it is', () => {
    const local = filled();
    const session = filled();
    local.setItem(AUTH.LAST_USER_STORAGE_KEY, 'alice');

    expect(clearAccountStateForGuest([local, session])).toBe(true);

    for (const key of PER_USER_STORAGE_KEYS) {
      expect(local.getItem(key)).toBeNull();
      expect(session.getItem(key)).toBeNull();
    }
    // Removing it would fire a `storage` event that reloads the account's other open tabs, and the next sign-in compares it.
    expect(local.getItem(AUTH.LAST_USER_STORAGE_KEY)).toBe('alice');
    expect(local.getItem(COLOR_THEME_STORAGE_KEY)).toBe('dark');
  });

  it('never writes or removes the last-user key, so no other tab is told anything', () => {
    const local = filled();
    local.setItem(AUTH.LAST_USER_STORAGE_KEY, 'alice');
    const touched: string[] = [];
    const watching = {
      getItem: (key: string) => local.getItem(key),
      setItem: (key: string, value: string) => {
        touched.push(key);
        local.setItem(key, value);
      },
      removeItem: (key: string) => {
        touched.push(key);
        local.removeItem(key);
      },
    };
    clearAccountStateForGuest([watching]);
    expect(touched).not.toContain(AUTH.LAST_USER_STORAGE_KEY);
  });

  it('keeps what an earlier guest of this browser did: it goes on into the first account', () => {
    const local = filled();
    expect(clearAccountStateForGuest([local])).toBe(false);
    expect(local.getItem(STORAGE_KEYS.INFLIGHT_JOBS)).toBe('x');
    // A guest is nobody's account: it never writes the last user.
    expect(local.getItem(AUTH.LAST_USER_STORAGE_KEY)).toBeNull();
  });

  it('keeps the draft a guest typed for the sign-up', () => {
    const local = filled();
    local.setItem(AUTH.LAST_USER_STORAGE_KEY, 'alice');
    local.setItem(AUTH.GUEST_DRAFT_STORAGE_KEY, '{"prompt":"hi"}');
    clearAccountStateForGuest([local]);
    expect(local.getItem(AUTH.GUEST_DRAFT_STORAGE_KEY)).toBe('{"prompt":"hi"}');
  });

  it('never touches the draft when a first account signs in after guest use', () => {
    const local = filled();
    local.setItem(AUTH.GUEST_DRAFT_STORAGE_KEY, '{"prompt":"hi"}');
    expect(clearPreviousAccount('bob', [local])).toBe(false);
    expect(local.getItem(AUTH.GUEST_DRAFT_STORAGE_KEY)).toBe('{"prompt":"hi"}');
    // And when another account was there before, the draft still stays: it is not a per-user key.
    local.setItem(AUTH.LAST_USER_STORAGE_KEY, 'alice');
    expect(clearPreviousAccount('carol', [local])).toBe(true);
    expect(local.getItem(AUTH.GUEST_DRAFT_STORAGE_KEY)).toBe('{"prompt":"hi"}');
  });
});
