/**
 * The plan of the signed-in account outside React (stores, services), and a refresh of its generation count.
 * Components use `hooks/usePlan.ts` instead.
 */

// Direct store import, as in services/api.ts: the barrel imports every store, which import the services.
import { useAccountStore } from '@/store/accountStore';
import { createGenerationSettler } from '@/lib/plan/generationSettle';
import { modelForPlan, planAccess, type PlanAccess } from '@/lib/plan/planAccess';
import { PLAN } from '@/utils/constants';

export function currentPlanAccess(): PlanAccess {
  const { authMode, me } = useAccountStore.getState();
  return planAccess(authMode, me);
}

/** The model to send: the chosen one, or a free account's fixed default (also when a saved scene names another). */
export function planModel(kind: keyof typeof PLAN.FREE_MODELS, chosen: string): string {
  return modelForPlan(currentPlanAccess(), kind, chosen);
}

/** Read the generation count once, after a scene started: the composer then shows it running. Members: nothing to do. */
export function refreshGenerations(): void {
  if (!currentPlanAccess().isFree) return;
  void useAccountStore.getState().load();
}

const settler = createGenerationSettler({
  load: () => useAccountStore.getState().load(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  delaysMs: PLAN.SETTLE_DELAYS_MS,
});

/**
 * After a scene generation ended, failed, was stopped or recovered: wait for `after` (the cancel request), then read
 * the count again until the backend no longer says one runs (it gives the credit back a moment later). Bounded.
 */
export function settleGenerations(after?: Promise<unknown>): void {
  if (!currentPlanAccess().isFree) return;
  void settler(after);
}

/**
 * While the account says a generation runs, a tab coming back into view reads it again: the generation may have
 * ended in another tab or while this one slept. Returns the stop function.
 */
export function settleGenerationsWhenVisible(): () => void {
  const onVisibility = () => {
    if (document.visibilityState !== 'visible') return;
    if (currentPlanAccess().generations?.running) settleGenerations();
  };
  document.addEventListener('visibilitychange', onVisibility);
  return () => document.removeEventListener('visibilitychange', onVisibility);
}
