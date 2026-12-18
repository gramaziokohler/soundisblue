/**
 * SimulationCheckPanel — the Check step of every simulation card (ray-tracing, wave-based, hybrid):
 * the geometry check, laid out from the verdict down to the details.
 *
 * 1. Status: running (progress, Cancel), not checked yet, or the verdict (ready / warnings to review
 *    / errors block the run) with "outdated" when the inputs changed, and Re-check.
 * 2. "Run anyway" when the last run was stopped by errors.
 * 3. Key figures: walls, air volume, leaking rays.
 * 4. Issues (errors and warnings): hover highlights in 3D, click frames the camera.
 * 5. 3D preview: the toggle, then its colour and filter options (collapsible).
 * 6. Details and auto-fixes (collapsible): mesh statistics and the info-level notes.
 * 7. The wave grid. The wave-based card's check is one job that also builds the grid: one progress bar,
 *    its mesh issues listed as soon as they are ready ("grid checks pending"), then the merged list where
 *    the grid answers leaks and seed clearance, and the grid itself (PffdtdVoxelDetails). The hybrid
 *    card's wave part keeps its separate voxel preview (PffdtdVoxelPreviewPanel). Voxels and the mesh
 *    preview exclude each other in 3D.
 *
 * The check runs in the simulation preflight store (useSimulationPreflightStore); the wave-based
 * card's check also covers the wave solver (grid size, GPU memory, solve time, seed clearance).
 */

'use client';

import { useEffect, useMemo } from 'react';
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import { usePffdtdVisualsStore, useSimulationPreflightStore } from '@/store';
import { Badge } from '@/components/ui/Badge';
import { CollapsibleGroup } from '@/components/ui/CollapsibleGroup';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { OptionalHoverTip } from '@/components/ui/HoverTip';
import { Notice } from '@/components/ui/Notice';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { ToggleField } from '@/components/ui/ToggleField';
import { ApplyAllFixes, PreflightIssueList } from './PreflightIssueList';
import { PreflightPreviewControls } from './PreflightPreviewControls';
import { PffdtdVoxelPreviewPanel, type VoxelPreviewControl } from './PffdtdVoxelPreviewPanel';
import { PffdtdVoxelDetails } from './PffdtdVoxelDetails';
import { PlanLockNote } from '@/components/ui/PlanLock';
import { planLockText, type PlanFeature } from '@/lib/plan/planAccess';
import type { PreflightStats } from '@/types/simulationPreflight';

/** The card's wiring of its geometry check. */
export interface PreflightPanelControl {
  /** Input signature of the card right now (compared with the result's). */
  currentSignature: string | null;
  /** Launch the check with the card's current inputs. */
  onRun: () => void;
  /** The last Run was stopped by geometry errors. */
  runBlocked?: boolean;
  onRunAnyway?: () => void;
  onDismissBlocked?: () => void;
  disabled?: boolean;
  /** A free account: the check is part of full accounts, so it is not offered (the lock says why). */
  locked?: PlanFeature;
}

interface SimulationCheckPanelProps extends PreflightPanelControl {
  configId: string;
  /** A "Start simulation" button at the end (a completed card has no footer button). */
  onStart?: () => void;
  startDisabled?: boolean;
  startDisabledReason?: string;
  /** The hybrid card's wave grid: a separate voxel preview. */
  voxelPreview?: VoxelPreviewControl;
  /** The wave-based card: the check builds the grid itself (one job, one progress bar). */
  waveCheck?: boolean;
}

type Verdict = 'ok' | 'warnings' | 'errors';

const VERDICT_STYLE: Record<Verdict, { color: string; Icon: typeof CheckCircle2 }> = {
  ok: { color: 'var(--color-success)', Icon: CheckCircle2 },
  warnings: { color: 'var(--color-warning)', Icon: AlertTriangle },
  errors: { color: 'var(--color-error)', Icon: XCircle },
};

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

function verdictTitle(verdict: Verdict, errors: number, warnings: number): string {
  if (verdict === 'errors') return `${plural(errors, 'error')} will make the result wrong`;
  if (verdict === 'warnings') return `Ready, ${plural(warnings, 'warning')} to review`;
  return 'Geometry ready to simulate';
}

/** A small figure tile: label over value. */
function Figure({ label, value, title }: { label: string; value: string; title?: string }) {
  return (
    <OptionalHoverTip label={title}>
      <div className="min-w-0 flex-1 rounded px-1.5 py-1" style={{ backgroundColor: 'var(--color-secondary-lighter)' }}>
        <div className="truncate text-xxs text-secondary-hover">{label}</div>
        <div className="truncate text-xs font-semibold">{value}</div>
      </div>
    </OptionalHoverTip>
  );
}

function statsDetails(stats: PreflightStats): string[] {
  const rows = [
    `${stats.input_faces.toLocaleString()} input faces, ${stats.welded_faces.toLocaleString()} after welding`,
    `${stats.components.toLocaleString()} parts, ${stats.closed_components.toLocaleString()} closed`,
  ];
  if (stats.flipped_faces) rows.push(`${stats.flipped_faces.toLocaleString()} faces flipped to face the air`);
  if (stats.two_sided_faces) rows.push(`${stats.two_sided_faces.toLocaleString()} faces made double-sided`);
  if (stats.duplicate_faces) rows.push(`${stats.duplicate_faces.toLocaleString()} duplicate faces removed`);
  if (stats.dropped_unassigned_faces) rows.push(`${stats.dropped_unassigned_faces.toLocaleString()} faces without a material left out`);
  rows.push(`Air volume by ${stats.air_volume_method}`);
  return rows;
}

export function SimulationCheckPanel({
  configId,
  currentSignature,
  onRun,
  runBlocked = false,
  onRunAnyway,
  onDismissBlocked,
  disabled = false,
  locked,
  onStart,
  startDisabled = false,
  startDisabledReason,
  voxelPreview,
  waveCheck = false,
}: SimulationCheckPanelProps) {
  const entry = useSimulationPreflightStore((s) => s.entries[configId]);
  const previewConfigId = useSimulationPreflightStore((s) => s.previewConfigId);
  const setPreviewConfig = useSimulationPreflightStore((s) => s.setPreviewConfig);
  const cancelPreflight = useSimulationPreflightStore((s) => s.cancelPreflight);

  const isRunning = entry?.status === 'running';
  const isDone = entry?.status === 'done';
  // A wave check shows its mesh issues while it still builds the grid.
  const gridPending = isRunning && !!entry?.meshChecked;
  const payload = isDone || gridPending ? entry?.payload ?? null : null;
  const isStale = isDone && !!payload && !!currentSignature && entry?.signature !== currentSignature;
  const grid = usePffdtdVisualsStore((s) => (waveCheck && isDone ? s.voxelPreviews[configId]?.payload?.grid ?? null : null));
  const isPreviewed = previewConfigId === configId;
  const errors = entry?.summary?.n_errors ?? 0;
  const warnings = entry?.summary?.n_warnings ?? 0;
  const verdict: Verdict = errors > 0 ? 'errors' : warnings > 0 ? 'warnings' : 'ok';
  const problems = useMemo(() => payload?.issues.filter((i) => i.severity !== 'info') ?? [], [payload]);
  const notes = useMemo(() => payload?.issues.filter((i) => i.severity === 'info') ?? [], [payload]);

  // Hide this card's preview when the step unmounts (back to Setup, card collapsed or removed).
  useEffect(() => () => {
    const s = useSimulationPreflightStore.getState();
    if (s.previewConfigId === configId) s.setPreviewConfig(null);
    if (s.fixPreview?.configId === configId) s.previewFix(configId, null);
  }, [configId]);

  const recheck = (
    <button
      type="button"
      disabled={disabled || (locked !== undefined && !isRunning)}
      title={locked ? planLockText(locked) : undefined}
      onClick={() => (isRunning ? cancelPreflight(configId) : onRun())}
      className="flex shrink-0 cursor-pointer items-center gap-1 rounded border border-primary bg-transparent px-2 text-xxs font-semibold leading-4 text-primary transition-colors hover:bg-primary hover:text-white disabled:cursor-not-allowed disabled:opacity-50"
    >
      {!isRunning && <RefreshCw size={10} />}
      {isRunning ? 'Cancel' : payload ? 'Re-check' : 'Check geometry'}
    </button>
  );

  return (
    <div className="card-stack">
      {locked && <PlanLockNote feature={locked} />}
      {/* 1. Status */}
      {isRunning ? (
        <div className="card-field">
          <div className="flex items-center gap-2">
            <span className="flex-1 text-xs">{waveCheck ? 'Checking the geometry and the wave grid...' : 'Checking the geometry...'}</span>
            {recheck}
          </div>
          <ProgressBar value={(entry?.progress ?? 0) / 100} label={waveCheck ? 'Wave check' : 'Geometry check'} />
          {entry?.statusText && <span className="text-xxs text-secondary-hover">{entry.statusText}</span>}
        </div>
      ) : isDone && payload ? (
        <div
          className="flex items-center gap-2 rounded border px-2 py-1.5"
          style={{ borderColor: VERDICT_STYLE[verdict].color }}
        >
          {(() => {
            const { Icon, color } = VERDICT_STYLE[verdict];
            return <Icon size={16} className="shrink-0" style={{ color }} />;
          })()}
          <div className="min-w-0 flex-1">
            <div className="text-xs font-semibold leading-4">{verdictTitle(verdict, errors, warnings)}</div>
            {isStale && (
              <Badge title="The settings, materials or positions changed since this check">outdated: re-check</Badge>
            )}
          </div>
          {recheck}
        </div>
      ) : (
        <div className="flex items-center gap-2">
          <span className="flex-1 text-xs text-secondary-hover">The geometry has not been checked yet.</span>
          {recheck}
        </div>
      )}
      {entry?.status === 'error' && entry.error && <Notice type="error" message={entry.error} />}

      {/* 2. Run anyway */}
      {runBlocked && payload && onRunAnyway && onDismissBlocked && (
        <ConfirmDialog
          variant="warning"
          message={`The run was stopped: ${plural(errors, 'error')} in the geometry will make the result wrong.`}
          confirmLabel="Run anyway"
          cancelLabel="Review"
          onConfirm={onRunAnyway}
          onCancel={onDismissBlocked}
        />
      )}

      {payload && (
        <>
          {/* 3. Key figures */}
          <div className="flex gap-1">
            <Figure
              label="Walls"
              value={payload.stats.simulated_walls.toLocaleString()}
              title={`${payload.stats.welded_faces.toLocaleString()} faces merged into ${payload.stats.simulated_walls.toLocaleString()} walls`}
            />
            <Figure label="Air volume" value={`${Math.round(payload.stats.air_volume_m3).toLocaleString()} m³`} />
            {waveCheck ? (
              // the grid answers leaks for a wave run: its spacing, not the rays' leak share
              <Figure
                label="Grid"
                value={grid ? `h = ${(grid.h * 100).toFixed(1)} cm` : gridPending ? '...' : '–'}
                title={grid ? `${grid.nodes.toLocaleString()} nodes, ${grid.gpu_memory_gb.toFixed(2)} GB GPU memory` : undefined}
              />
            ) : (
              <Figure
                label="Leaking rays"
                value={`${(payload.stats.leak_fraction * 100).toFixed(payload.stats.leak_fraction < 0.01 ? 1 : 0)} %`}
                title="Share of test rays that escape the room through openings"
              />
            )}
          </div>

          {/* 4. Issues */}
          <div className="card-field">
            <span className="text-xxs text-secondary-hover">
              Issues{problems.length > 0 ? ` (${problems.length})` : ''}
            </span>
            {problems.length > 0
              ? (
                <>
                  <ApplyAllFixes configId={configId} issues={problems} stale={isStale || gridPending} />
                  <PreflightIssueList issues={problems} showInfo={false} configId={configId} stale={isStale || gridPending} />
                </>
              )
              : !gridPending && <p className="text-xxs text-secondary-hover">No problems found.</p>}
            {gridPending && (
              <p className="text-xxs text-secondary-hover">
                Grid checks pending: leaks, clearance and thin materials are added once the grid is built.
              </p>
            )}
          </div>

          {/* 5. 3D preview */}
          <div className="card-stack--md">
            <ToggleField
              checked={isPreviewed}
              onChange={(on) => setPreviewConfig(on ? configId : null)}
              label="Show the simulation mesh in 3D"
            />
            {isPreviewed && (
              <CollapsibleGroup label="Preview options" variant="section">
                <PreflightPreviewControls hasDiffractionEdges={!!payload.diffraction_edges?.length} />
              </CollapsibleGroup>
            )}
          </div>

          {/* 6. Details */}
          <CollapsibleGroup label={`Details and auto-fixes${notes.length ? ` (${notes.length})` : ''}`} variant="section">
            <ul className="card-stack--tight text-xxs leading-4 text-secondary-hover">
              {statsDetails(payload.stats).map((row) => <li key={row}>{row}</li>)}
            </ul>
            {notes.length > 0 && <PreflightIssueList issues={notes} showInfo configId={configId} stale={isStale || gridPending} />}
          </CollapsibleGroup>
        </>
      )}

      {/* 7. Wave grid */}
      {waveCheck && isDone && <PffdtdVoxelDetails configId={configId} />}
      {voxelPreview && <PffdtdVoxelPreviewPanel configId={configId} {...voxelPreview} />}

      {onStart && (
        <OptionalHoverTip label={startDisabled ? startDisabledReason : isRunning ? 'Wait for the geometry check to finish' : undefined}>
          <button
            type="button"
            onClick={onStart}
            disabled={startDisabled || isRunning}
            className="btn-primary"
          >
            Start simulation
          </button>
        </OptionalHoverTip>
      )}
    </div>
  );
}
