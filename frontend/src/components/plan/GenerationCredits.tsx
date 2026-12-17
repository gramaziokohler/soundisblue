'use client';

/**
 * A free account's scene generations where a scene starts: "2 of 3 generations left", the one-line hint before the
 * first one, why a start is not possible now (none left, or one running), and "Request access" at zero. Shows
 * nothing for members and outside Clerk mode.
 */

import { useState } from 'react';
import { RequestAccessDialog } from '@/components/plan/RequestAccessDialog';
import { usePlan } from '@/hooks/usePlan';
import { generationsLeft, sceneStartBlock } from '@/lib/plan/planAccess';
import { PLAN, generationsLeftLabel } from '@/utils/constants';

export interface GenerationCreditsProps {
  className?: string;
}

/**
 * Usage:
 * ```tsx
 * <GenerationCredits />
 * ```
 */
export function GenerationCredits({ className = '' }: GenerationCreditsProps) {
  const access = usePlan();
  const [asking, setAsking] = useState(false);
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
          <button type="button" className="bubble-chip self-start" onClick={() => setAsking(true)}>
            {PLAN.REQUEST_ACCESS}
          </button>
        </>
      )}
      {asking && <RequestAccessDialog onClose={() => setAsking(false)} />}
    </div>
  );
}
