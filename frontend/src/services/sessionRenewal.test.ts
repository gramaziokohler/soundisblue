import { describe, expect, it, vi } from 'vitest';
import {
  renewAcrossTabs,
  renewOutcomeOf,
  SessionRenewal,
  shareRenewalsAcrossTabs,
  type RenewOutcome,
} from '@/services/sessionRenewal';
import { ApiError } from '@/utils/api-error';
import { AUTH } from '@/utils/constants';

/** Timers the test fires by hand. */
function manualTimers() {
  const pending = new Map<number, () => void>();
  let next = 1;
  return {
    timers: {
      set: (fn: () => void, _ms: number) => {
        const id = next++;
        pending.set(id, fn);
        return id;
      },
      clear: (id: number) => void pending.delete(id),
    },
    delays: [] as number[],
    count: () => pending.size,
    fire: () => {
      const all = [...pending.values()];
      pending.clear();
      all.forEach((fn) => fn());
    },
  };
}

function renewalWith(outcomes: RenewOutcome[]) {
  const clock = manualTimers();
  const renewal = new SessionRenewal({ timers: clock.timers, retryDelaysMs: [10, 20] });
  const queue = [...outcomes];
  const renewer = vi.fn(async () => queue.shift() ?? 'renewed');
  const exit = vi.fn();
  renewal.setRenewer(renewer);
  renewal.setExit(exit);
  return { renewal, renewer, exit, clock };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('renewOutcomeOf', () => {
  it('sends only a signed-out exchange, or no Clerk session, to the login', () => {
    expect(renewOutcomeOf(new ApiError('x', 401, 'signed_out'))).toBe('signed-out');
  });

  it('treats offline, 429, 5xx and Clerk outages as temporary', () => {
    expect(renewOutcomeOf(new ApiError('offline', null))).toBe('temporary');
    expect(renewOutcomeOf(new ApiError('x', 429, 'rate_limited'))).toBe('temporary');
    expect(renewOutcomeOf(new ApiError('x', 503, 'login_unavailable'))).toBe('temporary');
    expect(renewOutcomeOf(new ApiError('x', 500))).toBe('temporary');
    expect(renewOutcomeOf(new Error('Clerk: network error'))).toBe('temporary');
    expect(renewOutcomeOf(new ApiError('x', 401, null))).toBe('temporary');
  });

  it('lets the gate explain a refused account', () => {
    expect(renewOutcomeOf(new ApiError('x', 403, 'blocked'))).toBe('refused');
    expect(renewOutcomeOf(new ApiError('x', 403, 'deleting'))).toBe('refused');
    expect(renewOutcomeOf(new ApiError('x', 409, 'email_in_use'))).toBe('refused');
  });
});

describe('SessionRenewal', () => {
  it('retries a temporary failure with backoff and says so until it works', async () => {
    const { renewal, renewer, exit, clock } = renewalWith(['temporary', 'temporary', 'renewed']);
    const statuses: string[] = [];
    renewal.subscribe(() => statuses.push(renewal.status));

    expect(await renewal.renew()).toBe('temporary');
    expect(renewal.status).toBe('retrying');
    expect(clock.count()).toBe(1);
    clock.fire();
    await flush();
    expect(renewer).toHaveBeenCalledTimes(2);
    expect(renewal.status).toBe('retrying');
    clock.fire();
    await flush();
    expect(renewer).toHaveBeenCalledTimes(3);
    expect(renewal.status).toBe('ok');
    expect(renewal.generation).toBe(1);
    expect(clock.count()).toBe(0);
    expect(exit).not.toHaveBeenCalled();
    expect(statuses).toEqual(['retrying', 'ok']);
  });

  it('leaves for the login only when signed out, and for the gate when refused', async () => {
    const signedOut = renewalWith(['signed-out']);
    expect(await signedOut.renewal.renew()).toBe('signed-out');
    expect(signedOut.exit).toHaveBeenCalledWith('signed-out');

    const refused = renewalWith(['refused']);
    expect(await refused.renewal.renew()).toBe('refused');
    expect(refused.exit).toHaveBeenCalledWith('refused');
    expect(refused.clock.count()).toBe(0);
  });

  it('counts a renewer that throws as temporary', async () => {
    const clock = manualTimers();
    const renewal = new SessionRenewal({ timers: clock.timers, retryDelaysMs: [10] });
    renewal.setRenewer(() => Promise.reject(new Error('boom')));
    expect(await renewal.renew()).toBe('temporary');
    expect(renewal.status).toBe('retrying');
  });

  it('stops retrying when another tab renewed', async () => {
    const { renewal, clock } = renewalWith(['temporary']);
    await renewal.renew();
    renewal.noteRenewedElsewhere();
    expect(renewal.status).toBe('ok');
    expect(renewal.generation).toBe(1);
    expect(clock.count()).toBe(0);
  });

  it('does nothing without a renewer (other modes, or while signing out)', async () => {
    const clock = manualTimers();
    const renewal = new SessionRenewal({ timers: clock.timers });
    const exit = vi.fn();
    renewal.setExit(exit);
    expect(await renewal.renew()).toBe('temporary');
    expect(renewal.status).toBe('ok');
    expect(exit).not.toHaveBeenCalled();
  });
});

describe('shareRenewalsAcrossTabs', () => {
  it('counts a renewal written by another tab', () => {
    const renewal = new SessionRenewal({ timers: manualTimers().timers });
    const target = new EventTarget();
    const stop = shareRenewalsAcrossTabs(renewal, target);
    target.dispatchEvent(Object.assign(new Event('storage'), { key: AUTH.SESSION_STARTED_STORAGE_KEY, newValue: '5' }));
    target.dispatchEvent(Object.assign(new Event('storage'), { key: 'other', newValue: '5' }));
    target.dispatchEvent(Object.assign(new Event('storage'), { key: AUTH.SESSION_STARTED_STORAGE_KEY, newValue: null }));
    expect(renewal.generation).toBe(1);
    stop();
    target.dispatchEvent(Object.assign(new Event('storage'), { key: AUTH.SESSION_STARTED_STORAGE_KEY, newValue: '6' }));
    expect(renewal.generation).toBe(1);
  });
});

describe('renewAcrossTabs', () => {
  /** A lock that runs one holder at a time, like navigator.locks. */
  function fakeLocks() {
    let chain: Promise<unknown> = Promise.resolve();
    const names: string[] = [];
    return {
      names,
      request<T>(name: string, run: () => Promise<T>): Promise<T> {
        names.push(name);
        const result = chain.then(run);
        chain = result.catch(() => undefined);
        return result;
      },
    };
  }

  it('exchanges under the lock', async () => {
    const locks = fakeLocks();
    const exchange = vi.fn(async (): Promise<RenewOutcome> => 'renewed');
    expect(await renewAcrossTabs({ locks, readStamp: () => '1', exchange })).toBe('renewed');
    expect(exchange).toHaveBeenCalledTimes(1);
    expect(locks.names).toEqual([AUTH.RENEW_LOCK_NAME]);
  });

  it('does not exchange again when another tab renewed while it waited for the lock', async () => {
    const locks = fakeLocks();
    let stamp = '1';
    const first = vi.fn(async (): Promise<RenewOutcome> => {
      stamp = '2';
      return 'renewed';
    });
    const second = vi.fn(async (): Promise<RenewOutcome> => 'renewed');
    const results = await Promise.all([
      renewAcrossTabs({ locks, readStamp: () => stamp, exchange: first }),
      renewAcrossTabs({ locks, readStamp: () => stamp, exchange: second }),
    ]);
    expect(results).toEqual(['renewed', 'renewed']);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it('exchanges directly without Web Locks', async () => {
    const exchange = vi.fn(async (): Promise<RenewOutcome> => 'temporary');
    expect(await renewAcrossTabs({ locks: null, readStamp: () => null, exchange })).toBe('temporary');
    expect(exchange).toHaveBeenCalledTimes(1);
  });
});
