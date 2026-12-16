import { describe, expect, it } from 'vitest';
import { claimReload } from '@/lib/auth/reloadOnce';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

describe('claimReload', () => {
  it('allows one reload per reason within the guard time, never a loop', () => {
    const storage = memoryStorage();
    expect(claimReload(storage, 'k', 1000, 60_000)).toBe(true);
    expect(claimReload(storage, 'k', 30_000, 60_000)).toBe(false);
    expect(claimReload(storage, 'other', 30_000, 60_000)).toBe(true);
    expect(claimReload(storage, 'k', 61_001, 60_000)).toBe(true);
  });

  it('refuses when storage is blocked: without a memory a reload could loop', () => {
    const blocked = {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    };
    expect(claimReload(blocked, 'k', 1000, 60_000)).toBe(false);
  });
});
