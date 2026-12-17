import { describe, expect, it, vi } from 'vitest';
import { createGenerationSettler } from '@/lib/plan/generationSettle';
import type { Me } from '@/types';

function me(running: boolean | null): Me {
  return {
    email: 'a@b.c',
    user_id: 'u1',
    display_name: null,
    plan: 'free',
    status: 'active',
    is_admin: false,
    auth_mode: 'clerk',
    terms_accepted: true,
    generations: running === null ? null : { used: 1, limit: 3, running },
  };
}

function setup(answers: Array<Me | null>, delaysMs = [10, 20, 40]) {
  const queue = [...answers];
  const order: string[] = [];
  const load = vi.fn(async () => {
    order.push('load');
    return queue.length > 0 ? queue.shift() ?? null : me(false);
  });
  const sleeps: number[] = [];
  const sleep = vi.fn(async (ms: number) => {
    order.push(`sleep ${ms}`);
    sleeps.push(ms);
  });
  const settle = createGenerationSettler({ load, sleep, delaysMs });
  return { settle, load, sleeps, order };
}

describe('createGenerationSettler', () => {
  it('reads the account again with backoff until no generation runs', async () => {
    const { settle, load, sleeps } = setup([me(true), me(true), me(false)]);
    await settle();
    expect(load).toHaveBeenCalledTimes(3);
    expect(sleeps).toEqual([10, 20]);
  });

  it('gives up after the last wait (bounded)', async () => {
    const { settle, load, sleeps } = setup([me(true), me(true), me(true), me(true), me(true), me(true)]);
    await settle();
    expect(load).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([10, 20, 40]);
  });

  it('waits for the cancel request before the first read', async () => {
    const { settle, order } = setup([me(false)]);
    let cancelDone!: () => void;
    const cancel = new Promise<void>((resolve) => {
      cancelDone = () => {
        order.push('cancelled');
        resolve();
      };
    });
    const done = settle(cancel);
    await Promise.resolve();
    expect(order).toEqual([]);
    cancelDone();
    await done;
    expect(order).toEqual(['cancelled', 'load']);
  });

  it('keeps reading when a read fails, and stops for members (nothing counted)', async () => {
    const failing = setup([null, me(null)]);
    await failing.settle();
    expect(failing.load).toHaveBeenCalledTimes(2);
  });

  it('runs one loop at a time; a call during a read reads once more after it', async () => {
    let settle: ReturnType<typeof createGenerationSettler> | null = null;
    let second: Promise<void> | null = null;
    const load = vi.fn(async () => {
      if (!second && settle) second = settle();
      return me(false);
    });
    settle = createGenerationSettler({ load, sleep: async () => undefined, delaysMs: [10] });
    const first = settle();
    await first;
    expect(second).toBe(first);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('waits for every cancel given before a read', async () => {
    const { settle, order } = setup([me(false)]);
    let release!: () => void;
    const late = new Promise<void>((resolve) => {
      release = () => {
        order.push('late cancel');
        resolve();
      };
    });
    const done = settle();
    void settle(late);
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual([]);
    release();
    await done;
    expect(order).toEqual(['late cancel', 'load']);
  });
});
