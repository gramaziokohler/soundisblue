'use client';

/**
 * How a members' feature shows to a free account: never hidden, never a request that is refused, but the control
 * in a locked state with a lock and one short sentence, which keyboard and screen-reader users get too.
 *
 * Usage:
 * ```tsx
 * const { canImport } = usePlan();
 * {canImport ? <UploadButton /> : <PlanLockButton label="Upload a model" feature="import" />}
 * <PlanLockNote feature="simulation" />
 * ```
 */

import { Lock } from 'lucide-react';
import { PLAN } from '@/utils/constants';

export type PlanFeature = keyof typeof PLAN.FEATURES;

const LOCK_ICON_PX = 12;

/** "Part of full accounts: importing models and project files", for tooltips and disabled options. */
export function planLockText(feature: PlanFeature): string {
  return `${PLAN.LOCKED}: ${PLAN.FEATURES[feature]}`;
}

export interface PlanLockNoteProps {
  feature: PlanFeature;
  className?: string;
}

/** The one line beside or instead of a locked control. */
export function PlanLockNote({ feature, className = '' }: PlanLockNoteProps) {
  return (
    <p className={`plan-lock ${className}`} title={planLockText(feature)}>
      <Lock size={LOCK_ICON_PX} aria-hidden="true" />
      <span>{PLAN.LOCKED}</span>
      <span className="sr-only">: {PLAN.FEATURES[feature]}</span>
    </p>
  );
}

export interface PlanLockButtonProps {
  /** What the control does for a member ("Upload a model"). */
  label: string;
  feature: PlanFeature;
  /** `inline`: inside a sentence, without a frame. */
  variant?: 'block' | 'inline';
  className?: string;
}

/**
 * The control itself, locked: it keeps its place and stays focusable (`aria-disabled`, not `disabled`), so a
 * keyboard reaches it and a screen reader reads why it does nothing.
 */
export function PlanLockButton({ label, feature, variant = 'block', className = '' }: PlanLockButtonProps) {
  return (
    <button
      type="button"
      className={`plan-lock-button ${variant === 'inline' ? 'plan-lock-button--inline' : ''} ${className}`}
      aria-disabled="true"
      aria-label={`${label}. ${planLockText(feature)}`}
      title={planLockText(feature)}
      onClick={(e) => e.preventDefault()}
    >
      <Lock size={LOCK_ICON_PX} aria-hidden="true" />
      <span>{label}</span>
      <span className="plan-lock-button__note" aria-hidden="true">
        {PLAN.LOCKED}
      </span>
    </button>
  );
}
