import { describe, expect, it } from 'vitest';
import { configFailure, configRetryDelay, readCachedMode, writeCachedMode } from '@/lib/auth/authConfigLoad';
import { ApiError } from '@/utils/api-error';
import { AUTH } from '@/utils/constants';

function memoryStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => void values.set(key, value),
  };
}

describe('configRetryDelay', () => {
  it('backs off while "Connecting…" shows, then gives up to the unreachable panel', () => {
    const delays = AUTH.CONFIG_RETRY_DELAYS_MS.map((_, attempt) => configRetryDelay(attempt));
    expect(delays).toEqual([...AUTH.CONFIG_RETRY_DELAYS_MS]);
    // A backend restart during a deploy takes up to about a minute.
    expect(delays.reduce((a, b) => (a ?? 0) + (b ?? 0), 0)).toBeGreaterThanOrEqual(60 * 1000);
    expect(configRetryDelay(AUTH.CONFIG_RETRY_DELAYS_MS.length)).toBeNull();
  });
});

describe('configFailure', () => {
  it('reloads for an answer of Cloudflare Access (HTML or a redirect)', () => {
    expect(configFailure(new ApiError('x', 0, 'access_login'))).toBe('access-login');
    expect(configFailure(new ApiError('x', 200, 'access_login'))).toBe('access-login');
  });

  it('retries anything else', () => {
    expect(configFailure(new ApiError('x', null))).toBe('retry');
    expect(configFailure(new ApiError('x', 502))).toBe('retry');
    expect(configFailure(new Error('aborted'))).toBe('retry');
  });
});

describe('cached auth mode', () => {
  it('remembers the last mode for this tab', () => {
    const storage = memoryStorage();
    expect(readCachedMode(storage)).toBeNull();
    writeCachedMode(storage, 'cloudflare');
    expect(readCachedMode(storage)).toBe('cloudflare');
    writeCachedMode(storage, 'clerk');
    expect(readCachedMode(storage)).toBe('clerk');
  });

  it('ignores a value that is no mode', () => {
    const storage = memoryStorage();
    storage.setItem(AUTH.AUTH_MODE_STORAGE_KEY, 'nonsense');
    expect(readCachedMode(storage)).toBeNull();
  });
});
