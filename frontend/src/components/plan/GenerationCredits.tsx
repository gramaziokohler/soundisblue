'use client';

/**
 * A free account's scene generations where a scene starts: "2 of 3 generations left", the one-line hint before the
 * first one, why a start is not possible now (none left, or one running), and "Request a full account" at zero.
 * Shows nothing for members and outside Clerk mode.
 */

import { RequestAccessButton } from '@/components/plan/RequestAccessButton';
import { usePlan } from '@/hooks/usePlan';
import { generationsLeft, sceneStartBlock } from '@/lib/plan/planAccess';
import { PLAN, generationsLeftLabel } from '@/utils/constants';

export interface GenerationCreditsProps {
  className?: string;
  /** False where the request is offered anyway (the account page): no second button for it. */
  showRequest?: boolean;
}

/**
 * Usage:
 * ```tsx
 * <GenerationCredits />
 * ```
 */
export function GenerationCredits({ className = '', showRequest = true }: GenerationCreditsProps) {
  const access = usePlan();
  const { generations } = access;
  if (!access.isFree || generations === null) return null;

  const left = generationsLeft(generations);
  const block = sceneStartBlock(access);

  return (
    <div className={`flex flex-col gap-1 text-[10px] text-secondary-hover ${className}`} role="status" aria-live="polite">
      <p className="m-0 font-medium text-foreground">{generationsLeftLabel(left, generations.limit)}</p>
      {block === null && generations.used === 0 && <p className="m-0">{PLAN.FIRST_START_HINT}</p>}
      {block === 'running' && <p className="m-0">{PLAN.RUNNING}</p>}
      {block === 'no_generations' && (
        <>
          <p className="m-0">
            {PLAN.NO_GENERATIONS_LEFT} {PLAN.EXISTING_STAY}
          </p>
          {showRequest && <RequestAccessButton variant="chip" className="self-start" />}
        </>
      )}
    </div>
  );
}
