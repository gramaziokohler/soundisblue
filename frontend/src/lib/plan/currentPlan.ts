/**
 * The plan of the signed-in account outside React (stores, services), and a refresh of its generation count.
 * Components use `hooks/usePlan.ts` instead.
 */

// Direct store import, as in services/api.ts: the barrel imports every store, which import the services.
import { useAccountStore } from '@/store/accountStore';
import { modelForPlan, planAccess, type PlanAccess } from '@/lib/plan/planAccess';
import type { PLAN } from '@/utils/constants';

export function currentPlanAccess(): PlanAccess {
  const { authMode, me } = useAccountStore.getState();
  return planAccess(authMode, me);
}

/** The model to send: the chosen one, or a free account's fixed default (also when a saved scene names another). */
export function planModel(kind: keyof typeof PLAN.FREE_MODELS, chosen: string): string {
  return modelForPlan(currentPlanAccess(), kind, chosen);
}

/** Read the generation count again after a scene started, ended, failed or was cancelled. Members: nothing to do. */
export function refreshGenerations(): void {
  if (!currentPlanAccess().isFree) return;
  void useAccountStore.getState().load();
}
