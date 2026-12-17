/**
 * PffdtdVoxelPreviewPanel — the voxel grid a wave solve will simulate (wave-based card, hybrid card's
 * Check step for its wave part).
 *
 * Runs a voxelisation-only job (no solve) for the card's geometry and grid settings. While it runs
 * the button is greyed out (Cancel sits by the progress bar); once it is done the button shows / hides
 * the boundary nodes in 3D, and a preview that finishes while this panel is mounted shows itself once
 * (not when it finishes with the card collapsed or on another step: the store only flags it when a
 * panel is registered; not when the same card's mesh preview is on: the two 3D previews exclude each other). When the inputs change the result is
 * "outdated" and the button re-runs it. The results (grid size, boundary nodes per material, grid
 * problems such as seeds too close to a surface, unreachable listeners, leaks, materials lost to thin
 * geometry) sit in a collapsible section; clicking a located problem frames the camera on it.
 */

'use client';

import { useEffect, useMemo, useState } from 'react';
import { useAcousticMaterialStore, usePffdtdVisualsStore, useSimulationPreflightStore } from '@/store';
import { Badge } from '@/components/ui/Badge';
import { HoverTip, OptionalHoverTip } from '@/components/ui/HoverTip';
import { CollapsibleGroup } from '@/components/ui/CollapsibleGroup';
import { Notice } from '@/components/ui/Notice';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { PFFDTD_VISUALS } from '@/utils/constants';
import { PlanLockNote } from '@/components/ui/PlanLock';
import { planLockText, type PlanFeature } from '@/lib/plan/planAccess';
import { pffdtdMaterialColor, resolvePffdtdMaterial } from '@/lib/acoustics/pffdtd-materials';
import type { PffdtdProblemSeverity, PffdtdVoxelPreviewPayload } from '@/types/pffdtd';

/** Wiring provided by the simulation card (AcousticsSection). */
export interface VoxelPreviewControl {
  /** Request signature of the card right now (compared with the result's). */
  currentSignature: string | null;
  /** Launch the preview with the card's current inputs. */
  onRun: () => void;
  disabled?: boolean;
  /** A free account: the preview is part of full accounts, so it is not offered (the lock says why). */
  locked?: PlanFeature;
}

interface PffdtdVoxelPreviewPanelProps extends VoxelPreviewControl {
  configId: string;
}

export const SEVERITY_ORDER: Record<PffdtdProblemSeverity, number> = { error: 0, warning: 1, info: 2 };
export const SEVERITY_DOT: Record<PffdtdProblemSeverity, string> = {
  error: 'bg-error',
  warning: 'bg-warning',
  info: 'bg-primary',
};

const BUTTON = 'cursor-pointer rounded border border-primary px-2 text-xxs font-semibold leading-4 transition-colors '
  + 'disabled:cursor-not-allowed disabled:opacity-50';
const BUTTON_OFF = `${BUTTON} bg-transparent text-primary hover:bg-primary hover:text-white`;
const BUTTON_ON = `${BUTTON} bg-primary text-white hover:opacity-80`;

function gridLine(grid: PffdtdVoxelPreviewPayload['grid']): string {
  const [nx, ny, nz] = grid.shape;
  return [
    `h = ${(grid.h * 100).toFixed(1)} cm`,
    `${nx}×${ny}×${nz}`,
    `${grid.nodes.toLocaleString()} nodes`,
    `${grid.boundary_nodes.toLocaleString()} boundary`,
    `${grid.gpu_memory_gb.toFixed(2)} GB`,
  ].join(' · ');
}

export function PffdtdVoxelPreviewPanel({
  configId,
  currentSignature,
  onRun,
  disabled = false,
  locked,
}: PffdtdVoxelPreviewPanelProps) {
  const entry = usePffdtdVisualsStore((s) => s.voxelPreviews[configId]);
  const overlay = usePffdtdVisualsStore((s) => s.overlay);
  const setOverlay = usePffdtdVisualsStore((s) => s.setOverlay);
  const cancelVoxelPreview = usePffdtdVisualsStore((s) => s.cancelVoxelPreview);
  const focusedProblemId = usePffdtdVisualsStore((s) => s.focusedProblemId);
  const focusProblem = usePffdtdVisualsStore((s) => s.focusProblem);
  const availableMaterials = useAcousticMaterialStore((s) => s.availableMaterials);
  const [showInfo, setShowInfo] = useState(false);

  const isRunning = entry?.status === 'running';
  const payload = entry?.status === 'done' ? entry.payload : null;
  const isStale = !!payload && !!currentSignature && entry?.signature !== currentSignature;
  const isShown = overlay?.configId === configId && overlay.kind === 'voxels';
  const showVoxels = (on: boolean) => setOverlay(on ? { configId, kind: 'voxels', simulationId: null, sourceId: null } : null);

  // A finished preview shows its voxels once (the flag is consumed, so a re-render or a reopened card
  // does not force them back on), unless this card's mesh preview is on: the user chose that view.
  const autoShow = entry?.status === 'done' && entry.autoShow;
  const registerVoxelPanel = usePffdtdVisualsStore((s) => s.registerVoxelPanel);
  // Tell the store a panel for this card is mounted: only then does a finishing job flag autoShow.
  useEffect(() => registerVoxelPanel(configId), [registerVoxelPanel, configId]);
  useEffect(() => {
    if (!autoShow) return;
    const visuals = usePffdtdVisualsStore.getState();
    if (!visuals.consumeAutoShow(configId)) return;
    if (useSimulationPreflightStore.getState().previewConfigId === configId) return;
    if (visuals.voxelPreviews[configId]?.payload) {
      visuals.setOverlay({ configId, kind: 'voxels', simulationId: null, sourceId: null });
    }
  }, [autoShow, configId]);

  // Hide this card's voxel overlay when the panel unmounts (collapsed / removed / another step).
  useEffect(() => () => {
    const s = usePffdtdVisualsStore.getState();
    if (s.overlay?.configId === configId && s.overlay.kind === 'voxels') s.setOverlay(null);
  }, [configId]);

  const problems = useMemo(
    () =>
      (payload?.problems ?? [])
        .filter((p) => showInfo || p.severity !== 'info')
        .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]),
    [payload, showInfo],
  );
  const nErrors = payload?.problems.filter((p) => p.severity === 'error').length ?? 0;
  const nWarnings = payload?.problems.filter((p) => p.severity === 'warning').length ?? 0;

  const rigidColor = typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(PFFDTD_VISUALS.COLOR_VARS.RIGID).trim()
    : undefined;

  // The button: greyed out while voxelising; a show / hide toggle on a current result; else (re-)runs.
  const button = isRunning ? (
    <button type="button" disabled className={BUTTON_OFF}>Voxelising...</button>
  ) : payload && !isStale ? (
    <HoverTip label={isShown ? 'Hide the voxel points in 3D' : 'Show the voxel points in 3D'}>
      <button
        type="button"
        aria-pressed={isShown}
        disabled={!entry?.points}
        onClick={() => showVoxels(!isShown)}
        className={isShown ? BUTTON_ON : BUTTON_OFF}
      >
        {isShown ? 'Hide voxels' : 'Show voxels'}
      </button>
    </HoverTip>
  ) : (
    <button
      type="button"
      disabled={disabled || locked !== undefined}
      title={locked ? planLockText(locked) : undefined}
      onClick={onRun}
      className={BUTTON_OFF}
    >
      {payload ? 'Re-preview' : 'Preview voxels'}
    </button>
  );

  return (
    <div className="card-stack--md">
      <div className="flex items-center gap-1.5">
        <span className="text-xxs text-secondary-hover">Voxel grid</span>
        {payload && (
          <>
            {nErrors > 0 && <Badge variant="error">{nErrors} error{nErrors > 1 ? 's' : ''}</Badge>}
            {nWarnings > 0 && <Badge variant="warning">{nWarnings} warning{nWarnings > 1 ? 's' : ''}</Badge>}
            {nErrors + nWarnings === 0 && <Badge variant="success">OK</Badge>}
            {isStale && <Badge title="Inputs changed since the last preview">outdated</Badge>}
          </>
        )}
        <span className="flex-1" />
        {/* an outdated result shown in 3D can still be hidden before re-running */}
        {isStale && isShown && (
          <button type="button" onClick={() => showVoxels(false)} className={BUTTON_ON}>Hide voxels</button>
        )}
        {button}
      </div>
      {locked && (!payload || isStale) && <PlanLockNote feature={locked} />}

      {isRunning && (
        <div className="card-field">
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <ProgressBar value={(entry?.progress ?? 0) / 100} label="Voxel preview" />
            </div>
            <button
              type="button"
              onClick={() => cancelVoxelPreview(configId)}
              className="shrink-0 cursor-pointer text-xxs text-secondary-hover underline-offset-2 hover:underline"
            >
              Cancel
            </button>
          </div>
          <span className="text-xxs text-secondary-hover">{entry?.statusText}</span>
        </div>
      )}
      {entry?.status === 'error' && entry.error && <Notice type="error" message={entry.error} />}

      {payload && (
        <CollapsibleGroup
          label={`Voxel grid details${problems.length ? ` (${problems.length} problem${problems.length === 1 ? '' : 's'})` : ''}`}
          variant="section"
        >
          <span className="text-xxs text-secondary-hover">{gridLine(payload.grid)}</span>

          {/* Material legend: boundary nodes per material (same colours as the 3D points) */}
          <ul className="card-stack--tight">
            {payload.materials.map((m) => {
              const material = resolvePffdtdMaterial(m.material_id, availableMaterials);
              return (
                <li key={m.index} className="flex items-center gap-1.5 text-xxs">
                  <span
                    className="h-2 w-2 flex-none rounded-sm"
                    style={{ backgroundColor: pffdtdMaterialColor(m.material_id, availableMaterials) ?? rigidColor }}
                  />
                  <span className="min-w-0 flex-1 truncate">{material?.name ?? m.material_id ?? m.name}</span>
                  <span className="text-secondary-hover">{m.count.toLocaleString()}</span>
                </li>
              );
            })}
            {payload.rigid_count > 0 && (
              <li className="flex items-center gap-1.5 text-xxs">
                <span className="h-2 w-2 flex-none rounded-sm" style={{ backgroundColor: rigidColor }} />
                <span className="min-w-0 flex-1 truncate">Rigid (no material)</span>
                <span className="text-secondary-hover">{payload.rigid_count.toLocaleString()}</span>
              </li>
            )}
          </ul>

          {payload.leak_check.note && <p className="text-xxs text-secondary-hover">{payload.leak_check.note}</p>}

          {problems.length === 0 ? (
            <p className="text-xxs text-secondary-hover">No grid problems found.</p>
          ) : (
            <ul className="card-stack--tight max-h-[min(40vh,320px)] overflow-y-auto">
              {problems.map((problem) => {
                const located = problem.positions.length > 0;
                const isFocused = focusedProblemId === problem.id;
                return (
                  <li key={problem.id}>
                    <OptionalHoverTip label={located ? 'Show in 3D' : undefined}>
                      <button
                        type="button"
                        className={`flex w-full cursor-pointer items-start gap-1.5 rounded px-1 text-left text-xs leading-4 transition-colors hover:bg-secondary-light ${isFocused ? 'bg-secondary-light' : ''}`}
                        onClick={() => {
                          // Located problems also switch the voxel overlay on (the camera frames them).
                          if (located && !isShown) showVoxels(true);
                          focusProblem(isFocused ? null : problem.id);
                        }}
                      >
                        <span className={`mt-1 h-2 w-2 flex-none rounded-full ${SEVERITY_DOT[problem.severity]}`} />
                        <span className="min-w-0 flex-1">
                          {problem.title}
                          {isFocused && <span className="card-collapse-body block text-xxs text-secondary-hover">{problem.detail}</span>}
                        </span>
                      </button>
                    </OptionalHoverTip>
                  </li>
                );
              })}
            </ul>
          )}
          <button
            type="button"
            className="cursor-pointer self-start text-xxs text-secondary-hover underline-offset-2 hover:underline"
            onClick={() => setShowInfo((v) => !v)}
          >
            {showInfo ? 'Hide details' : 'Show details'}
          </button>
        </CollapsibleGroup>
      )}
    </div>
  );
}
