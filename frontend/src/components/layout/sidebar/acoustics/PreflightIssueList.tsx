/**
 * PreflightIssueList
 *
 * Issues of a geometry preflight, errors first. Hovering a row highlights the
 * issue in the 3D preview; clicking it frames the camera on it and expands
 * its explanation and the affected objects. An issue that comes with a fix (a source or listener too close to a
 * surface) offers to preview it in 3D and to apply it; both wait for a re-check once the inputs changed.
 */

'use client';

import { useMemo, useState } from 'react';
import { notifyError, useSimulationPreflightStore } from '@/store';
import { OptionalHoverTip } from '@/components/ui/HoverTip';
import { useCanEdit } from '@/hooks/useCanEdit';
import { formatMoveLength } from '@/lib/acoustics/apply-seed-fix';
import { applyPreflightFixes } from '@/lib/acoustics/apply-seed-fix-writer';
import { SIMULATION_PREFLIGHT } from '@/utils/constants';
import type { PreflightIssue, PreflightSeedFix, PreflightSeverity } from '@/types/simulationPreflight';

const SEVERITY_ORDER: Record<PreflightSeverity, number> = { error: 0, warning: 1, info: 2 };

const SEVERITY_DOT: Record<PreflightSeverity, string> = {
  error: 'bg-error',
  warning: 'bg-warning',
  info: 'bg-primary',
};

interface PreflightIssueListProps {
  issues: PreflightIssue[];
  /** Show info-level issues (auto-fixes, statistics). */
  showInfo: boolean;
  /** Card the issues belong to (the fix preview is shown per card). */
  configId: string;
  /** The inputs changed since the check: its fixes no longer match the scene. */
  stale: boolean;
}

const FIX_BUTTON_CLASS =
  'cursor-pointer rounded border border-primary bg-transparent px-2 text-xxs font-semibold leading-4 text-primary transition-colors hover:bg-primary hover:text-white disabled:cursor-not-allowed disabled:opacity-50';
const FIX_BUTTON_ON_CLASS = 'bg-primary text-white';
const STALE_FIX_TIP = 'Re-check first';

/** The distinct fixes of a result (several issues can carry the same one), in issue order. */
function distinctFixes(issues: ReadonlyArray<{ fix?: PreflightSeedFix | null }>): PreflightSeedFix[] {
  const byKey = new Map<string, PreflightSeedFix>();
  for (const { fix } of issues) {
    if (fix && !byKey.has(`${fix.seed_kind}:${fix.seed_id}`)) byKey.set(`${fix.seed_kind}:${fix.seed_id}`, fix);
  }
  return [...byKey.values()];
}

/**
 * Apply fixes of a card's check: the sources and listeners move in this click's undo step, the fix shown in 3D
 * goes away, and the panel's "outdated" badge then asks for a re-check.
 */
function applyCardFixes(configId: string, fixes: PreflightSeedFix[]): void {
  const store = useSimulationPreflightStore.getState();
  const plan = applyPreflightFixes(fixes, store.entries[configId]?.soundToPosKey ?? {});
  store.previewFix(configId, null);
  if (plan.skipped > 0) notifyError(`${plan.skipped} fix(es) not applied: the sound or listener is gone`, 'warning');
}

interface ApplyAllFixesProps {
  configId: string;
  issues: ReadonlyArray<{ fix?: PreflightSeedFix | null }>;
  stale: boolean;
}

/** "Apply all fixes (n)" when a check carries more than one distinct fix. */
export function ApplyAllFixes({ configId, issues, stale }: ApplyAllFixesProps) {
  const canEdit = useCanEdit();
  const fixes = distinctFixes(issues);
  if (!canEdit || fixes.length < 2) return null;
  return (
    <OptionalHoverTip label={stale ? STALE_FIX_TIP : undefined}>
      <button type="button" disabled={stale} className={`${FIX_BUTTON_CLASS} self-start`} onClick={() => applyCardFixes(configId, fixes)}>
        Apply all fixes ({fixes.length})
      </button>
    </OptionalHoverTip>
  );
}

function hasLocation(issue: PreflightIssue): boolean {
  return !!issue.position || !!issue.segment || issue.face_ids.length > 0 || issue.loop_ids.length > 0;
}

export function PreflightIssueList({ issues, showInfo, configId, stale }: PreflightIssueListProps) {
  const canEdit = useCanEdit();
  const focusedIssueId = useSimulationPreflightStore((s) => s.focusedIssueId);
  const fixPreview = useSimulationPreflightStore((s) => s.fixPreview);
  const previewFix = useSimulationPreflightStore((s) => s.previewFix);
  const focusIssue = useSimulationPreflightStore((s) => s.focusIssue);
  const hoverIssue = useSimulationPreflightStore((s) => s.hoverIssue);
  const [expanded, setExpanded] = useState<string | null>(null);

  const sorted = useMemo(
    () =>
      issues
        .filter((i) => showInfo || i.severity !== 'info')
        .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]),
    [issues, showInfo],
  );

  if (sorted.length === 0) {
    return <p className="text-xxs text-secondary-hover">No problems found.</p>;
  }

  return (
    <ul className="card-stack--tight max-h-[min(40vh,320px)] overflow-y-auto" onMouseLeave={() => hoverIssue(null)}>
      {sorted.map((issue) => {
        const isOpen = expanded === issue.id;
        const isFocused = focusedIssueId === issue.id;
        const objects = issue.object_ids.slice(0, SIMULATION_PREFLIGHT.MAX_LISTED_OBJECTS);
        const more = issue.object_ids.length - objects.length;
        const fix = issue.fix;
        const isFixPreviewed = fixPreview?.configId === configId && fixPreview.issueId === issue.id;
        return (
          <li key={issue.id} onMouseEnter={() => hoverIssue(issue.id)}>
            <OptionalHoverTip label={hasLocation(issue) ? 'Show in 3D' : undefined}>
              <button
                type="button"
                className={`flex w-full cursor-pointer items-start gap-1.5 rounded px-1 text-left text-xs leading-4 transition-colors hover:bg-secondary-light ${isFocused ? 'bg-secondary-light' : ''}`}
                onClick={() => {
                  setExpanded(isOpen ? null : issue.id);
                  if (hasLocation(issue)) focusIssue(issue.id);
                }}
              >
                <span className={`mt-1 h-2 w-2 flex-none rounded-full ${SEVERITY_DOT[issue.severity]}`} />
                <span className="min-w-0 flex-1">{issue.title}</span>
              </button>
            </OptionalHoverTip>
            {fix && (
              <div className="flex items-center gap-1.5 pl-4 text-xxs leading-4 text-secondary-hover">
                <span className="min-w-0 flex-1">Move {formatMoveLength(fix.moved_m)} into the air</span>
                <OptionalHoverTip label={stale && !isFixPreviewed ? STALE_FIX_TIP : undefined}>
                  <button
                    type="button"
                    // A preview already on can always be turned off, even once the inputs changed.
                    disabled={stale && !isFixPreviewed}
                    aria-pressed={isFixPreviewed}
                    className={`${FIX_BUTTON_CLASS} ${isFixPreviewed ? FIX_BUTTON_ON_CLASS : ''}`}
                    onClick={() => previewFix(configId, isFixPreviewed ? null : issue.id)}
                  >
                    Preview
                  </button>
                </OptionalHoverTip>
                {canEdit && (
                  <OptionalHoverTip label={stale ? STALE_FIX_TIP : undefined}>
                    <button type="button" disabled={stale} className={FIX_BUTTON_CLASS} onClick={() => applyCardFixes(configId, [fix])}>
                      Apply
                    </button>
                  </OptionalHoverTip>
                )}
              </div>
            )}
            {isOpen && (
              <div className="card-collapse-body pl-4 text-xxs leading-4 text-secondary-hover">
                <p>{issue.detail}</p>
                {objects.length > 0 && (
                  <p className="card-title-meta break-all">
                    Objects: {objects.join(', ')}
                    {more > 0 && ` (+${more} more)`}
                  </p>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
