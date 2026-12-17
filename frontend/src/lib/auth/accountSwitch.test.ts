import { describe, expect, it } from 'vitest';
import { clearPreviousAccount, PER_USER_STORAGE_KEYS } from '@/lib/auth/accountSwitch';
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
