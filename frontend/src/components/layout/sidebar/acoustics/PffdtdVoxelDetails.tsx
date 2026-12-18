/**
 * PffdtdVoxelDetails — the voxel grid of a wave-based card's geometry check: a "Show the voxel grid in 3D"
 * toggle, then (collapsible) the grid's size and memory, the boundary nodes per material and the leak-check note.
 * The grid's problems are not listed here: the check merged them into its issues.
 *
 * Also exports what the hybrid card's PffdtdVoxelPreviewPanel shares with it: `useVoxelPanel` (registers the
 * panel, shows a grid that finishes while it is mounted once, hides the voxels on unmount) and
 * `VoxelGridSummary`.
 */

'use client';

import { useEffect } from 'react';
import { useAcousticMaterialStore, usePffdtdVisualsStore, useSimulationPreflightStore } from '@/store';
import { CollapsibleGroup } from '@/components/ui/CollapsibleGroup';
import { ToggleField } from '@/components/ui/ToggleField';
import { PFFDTD_VISUALS } from '@/utils/constants';
import { pffdtdMaterialColor, resolvePffdtdMaterial } from '@/lib/acoustics/pffdtd-materials';
import type { PffdtdVoxelPreviewPayload } from '@/types/pffdtd';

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

/** A card's voxel panel: its entry, whether its voxels are shown, and the show / hide action. */
export function useVoxelPanel(configId: string) {
  const entry = usePffdtdVisualsStore((s) => s.voxelPreviews[configId]);
  const overlay = usePffdtdVisualsStore((s) => s.overlay);
  const setOverlay = usePffdtdVisualsStore((s) => s.setOverlay);
  const registerVoxelPanel = usePffdtdVisualsStore((s) => s.registerVoxelPanel);
  const isShown = overlay?.configId === configId && overlay.kind === 'voxels';
  const showVoxels = (on: boolean) => setOverlay(on ? { configId, kind: 'voxels', simulationId: null, sourceId: null } : null);

  // Tell the store a panel for this card is mounted: only then does a finishing grid flag autoShow.
  useEffect(() => registerVoxelPanel(configId), [registerVoxelPanel, configId]);

  // A finished grid shows its voxels once (the flag is consumed, so a re-render or a reopened card
  // does not force them back on), unless this card's mesh preview is on: the user chose that view.
  const autoShow = entry?.status === 'done' && entry.autoShow;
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

  return { entry, isShown, showVoxels };
}

/** Grid size and memory, boundary nodes per material (same colours as the 3D points), the leak-check note. */
export function VoxelGridSummary({ payload }: { payload: PffdtdVoxelPreviewPayload }) {
  const availableMaterials = useAcousticMaterialStore((s) => s.availableMaterials);
  const rigidColor = typeof document !== 'undefined'
    ? getComputedStyle(document.documentElement).getPropertyValue(PFFDTD_VISUALS.COLOR_VARS.RIGID).trim()
    : undefined;
  return (
    <>
      <span className="text-xxs text-secondary-hover">{gridLine(payload.grid)}</span>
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
    </>
  );
}

/** The wave-based card's grid, under its geometry check (current with it: same job, same signature). */
export function PffdtdVoxelDetails({ configId }: { configId: string }) {
  const { entry, isShown, showVoxels } = useVoxelPanel(configId);
  const payload = entry?.status === 'done' ? entry.payload : null;
  if (!payload) return null;
  return (
    <div className="card-stack--md">
      <ToggleField
        checked={isShown}
        onChange={showVoxels}
        disabled={!entry?.points}
        label="Show the voxel grid in 3D"
      />
      <CollapsibleGroup label="Voxel grid" variant="section">
        <VoxelGridSummary payload={payload} />
      </CollapsibleGroup>
    </div>
  );
}
