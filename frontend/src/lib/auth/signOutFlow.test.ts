import { describe, expect, it, vi } from 'vitest';
import { runSignOut, type SignOutDeps } from '@/lib/auth/signOutFlow';

function setup(overrides: Partial<SignOutDeps> = {}) {
  const order: string[] = [];
  const deps: SignOutDeps = {
    scene: {
      flush: vi.fn(async () => {
        order.push('flush');
        return true;
      }),
      release: vi.fn(() => void order.push('release')),
    },
    saveTimeoutMs: 50,
    stopRenewal: vi.fn(() => void order.push('stop renewal')),
    endSession: vi.fn(async () => void order.push('end session')),
    clerkSignOut: vi.fn(async (options: { redirectUrl: string }) => void order.push(`clerk ${options.redirectUrl}`)),
    navigate: vi.fn((url: string) => void order.push(`navigate ${url}`)),
    redirectUrl: '/',
    ...overrides,
  };
  return { deps, order };
}

describe('runSignOut', () => {
  it('saves the scene first, then ends both sessions and lets Clerk go to the page', async () => {
    const { deps, order } = setup();
    expect(await runSignOut(deps)).toBe('signed-out');
    expect(order).toEqual(['flush', 'release', 'stop renewal', 'end session', 'clerk /']);
    expect(deps.navigate).not.toHaveBeenCalled();
  });

  it('asks before signing out when the scene could not be saved', async () => {
    const { deps, order } = setup({
      scene: { flush: async () => false, release: vi.fn() },
    });
    expect(await runSignOut(deps)).toBe('unsaved');
    expect(order).toEqual([]);
    expect(deps.endSession).not.toHaveBeenCalled();
  });

  it('counts a save that takes too long, or throws, as not saved', async () => {
    const slow = setup({ scene: { flush: () => new Promise<boolean>(() => undefined), release: vi.fn() } });
    expect(await runSignOut(slow.deps)).toBe('unsaved');
    const failing = setup({ scene: { flush: () => Promise.reject(new Error('x')), release: vi.fn() } });
    expect(await runSignOut(failing.deps)).toBe('unsaved');
  });

  it('signs out anyway when asked, without saving and without a "Leave site?" prompt', async () => {
    const { deps, order } = setup();
    expect(await runSignOut(deps, { skipSave: true })).toBe('signed-out');
    expect(order).toEqual(['release', 'stop renewal', 'end session', 'clerk /']);
  });

  it('goes to the page itself when Clerk cannot sign out', async () => {
    const failing = setup({ clerkSignOut: vi.fn(async () => Promise.reject(new Error('offline'))) });
    await runSignOut(failing.deps);
    expect(failing.deps.navigate).toHaveBeenCalledWith('/');
    const none = setup({ clerkSignOut: null, scene: null });
    await runSignOut(none.deps);
    expect(none.order).toEqual(['stop renewal', 'end session', 'navigate /']);
  });

  it('still signs out of Clerk when ending our session fails', async () => {
    const { deps, order } = setup({ endSession: vi.fn(async () => Promise.reject(new Error('offline'))) });
    expect(await runSignOut(deps)).toBe('signed-out');
    expect(order).toContain('clerk /');
  });
});
