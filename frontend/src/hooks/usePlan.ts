/** Hook returning what the signed-in account's plan allows, used to lock members' features for free accounts. */

import { useMemo } from 'react';
import { planAccess, type PlanAccess } from '@/lib/plan/planAccess';
import { useAccountStore } from '@/store';

/**
 * Everything is allowed outside Clerk mode and for members; a free account gets `false` for the members'
 * features and its generation count. The share view is governed by `useCanEdit()`, not by this.
 *
 * Usage:
 * ```tsx
 * const { canImport } = usePlan();
 * {canImport ? <UploadButton /> : <PlanLockButton feature="import" />}
 * ```
 */
export function usePlan(): PlanAccess {
  const authMode = useAccountStore((s) => s.authMode);
  const me = useAccountStore((s) => s.me);
  return useMemo(() => planAccess(authMode, me), [authMode, me]);
}
