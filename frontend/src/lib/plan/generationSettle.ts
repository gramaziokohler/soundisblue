/**
 * After a free account's scene generation stopped, failed or was recovered, the backend gives the credit back a
 * moment later. Reading `GET /api/me` once, right away, can still see `running` and leave the composer disabled
 * until a reload: this reads it again with backoff until nothing runs, within a bounded time. Pure (its reads and
 * waits are given), so it is tested.
 */

import type { Me } from '@/types';

interface GenerationSettlerDeps {
  /** `GET /api/me`, stored where the app reads it; null when the read failed. */
  load: () => Promise<Me | null>;
  sleep: (ms: number) => Promise<void>;
  /** Waits between reads while a generation still runs; their sum bounds the whole. */
  delaysMs: readonly number[];
}

/**
 * Returns `settle(after?)`: wait for `after` (the cancel request), then read until no generation runs. One loop at a
 * time: a call while it runs joins it, and a call during a read makes it read once more.
 */
export function createGenerationSettler({ load, sleep, delaysMs }: GenerationSettlerDeps) {
  let current: Promise<void> | null = null;
  let waitFor: Promise<unknown> = Promise.resolve();
  let readAgain = false;

  const loop = async () => {
    let attempt = 0;
    for (;;) {
      // Every request given before this read has answered (a cancel arriving meanwhile is awaited too).
      let seen: Promise<unknown>;
      do {
        seen = waitFor;
        await seen;
      } while (seen !== waitFor);
      // A call during a wait gets the full time again.
      if (readAgain) attempt = 0;
      readAgain = false;
      const me = await load();
      if (readAgain) {
        attempt = 0;
        continue;
      }
      if (me !== null && !me.generations?.running) return;
      if (attempt >= delaysMs.length) return;
      await sleep(delaysMs[attempt]);
      attempt += 1;
    }
  };

  return function settle(after: Promise<unknown> = Promise.resolve()): Promise<void> {
    waitFor = Promise.all([waitFor, after.catch(() => undefined)]);
    if (current) {
      readAgain = true;
      return current;
    }
    current = loop().finally(() => {
      current = null;
    });
    return current;
  };
}
