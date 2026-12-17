/**
 * A page reload that happens at most once per reason within a guard time: a reload into the account gate (403
 * blocked / deleting) or into Cloudflare Access's login must never turn into a loop. Pure, so it is tested.
 */

type KeyValueStorage = Pick<Storage, 'getItem' | 'setItem'>;

/**
 * True when the page may reload now for `key`, and remembers that it did. False when it already did within
 * `guardMs`, or when the storage cannot remember it (a reload could then repeat forever).
 */
export function claimReload(storage: KeyValueStorage, key: string, now: number, guardMs: number): boolean {
  try {
    const last = Number(storage.getItem(key));
    if (Number.isFinite(last) && last > 0 && now - last < guardMs) return false;
    storage.setItem(key, String(now));
    return true;
  } catch {
    return false;
  }
}
