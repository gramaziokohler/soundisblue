/** Hook telling whether something has been waited for longer than a limit (e.g. Clerk's script that never loads). */

import { useEffect, useState } from 'react';

/**
 * True once `waiting` has stayed true for `limitMs`; false again as soon as it stops waiting.
 *
 * Usage:
 * ```tsx
 * const timedOut = useTimedOut(!isLoaded, AUTH.CLERK_LOAD_TIMEOUT_MS);
 * ```
 */
export function useTimedOut(waiting: boolean, limitMs: number): boolean {
  const [timedOut, setTimedOut] = useState(false);
  useEffect(() => {
    setTimedOut(false);
    if (!waiting) return;
    const timer = window.setTimeout(() => setTimedOut(true), limitMs);
    return () => window.clearTimeout(timer);
  }, [waiting, limitMs]);
  return waiting && timedOut;
}
