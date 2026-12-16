'use client';

/**
 * useGridPointIR — renders a grid point's IRs on demand, when the point is selected or activated.
 *
 * A ray-tracing run with grid listeners stores per point what renders its IRs (GRID_HEATMAP). When
 * `pointId` names a point of the card's run whose IRs the card does not hold yet, this hook asks the
 * backend for them (POST /api/pyroomacoustics/grid-point-ir): already rendered → imported at once;
 * else a CPU-light job renders them, polled until done, then imported. The imported IRs join the
 * card's `sourceReceiverIRMapping`, so playback, first-person mode and the IR previews treat them as
 * any pair's.
 *
 * Refresh survival: a pending job id is kept in sessionStorage (GRID_POINT_IR_JOBS_KEY) and polled
 * again when the point is picked after a reload, never started twice.
 */

import { useEffect, useState } from 'react';
import { usePlan } from '@/hooks/usePlan';
import { planLockText } from '@/lib/plan/planAccess';
import { apiService } from '@/services/api';
import { useAcousticsSimulationStore } from '@/store';
import { importPyroomIRFiles } from '@/utils/acousticMetrics';
import { GRID_HEATMAP, STORAGE_KEYS } from '@/utils/constants';
import { gridPointOf } from '@/utils/gridListenerPoints';
import type { GridPointIRState } from '@/types/gridHeatmap';
import type { SourceReceiverIRMapping } from '@/types/audio';
import type { AcousticPathsPayload } from '@/types/acousticPaths';

const GRID_POINT_IR_JOBS_KEY = STORAGE_KEYS.GRID_POINT_IR_JOBS;

function pendingJobs(): Record<string, string> {
  try {
    return JSON.parse(sessionStorage.getItem(GRID_POINT_IR_JOBS_KEY) ?? '{}') as Record<string, string>;
  } catch {
    return {};
  }
}

function setPendingJob(key: string, jobId: string | null): void {
  const jobs = pendingJobs();
  if (jobId) jobs[key] = jobId;
  else delete jobs[key];
  sessionStorage.setItem(GRID_POINT_IR_JOBS_KEY, JSON.stringify(jobs));
}

/** Whether the mapping holds an IR of every source at the receiver. */
function holdsPoint(mapping: SourceReceiverIRMapping | undefined, sourceIds: readonly string[], receiverId: string): boolean {
  return sourceIds.length > 0 && sourceIds.every((s) => !!mapping?.[s]?.[receiverId]);
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// The points' own sound paths, as their requests returned them (`${simulationId}:${pointId}`)
const pointPaths = new Map<string, AcousticPathsPayload | null>();

interface PointFiles {
  files: string[];
  paths: AcousticPathsPayload | null;
}

async function filesOf(simulationId: string, gridId: string, index: number, key: string, isCancelled: () => boolean): Promise<PointFiles | null> {
  let jobId: string | undefined = pendingJobs()[key];
  if (!jobId) {
    const response = await apiService.requestGridPointIR(simulationId, gridId, index);
    if (response.cached) return { files: response.ir_files, paths: response.paths ?? null };
    if (!response.job_id) throw new Error('The backend started no job for the point');
    jobId = response.job_id;
    setPendingJob(key, jobId);
  }
  try {
    while (!isCancelled()) {
      const status = await apiService.getGridPointIRStatus(jobId);
      if (status.error) throw new Error(status.error);
      if (status.cancelled) return null;
      if (status.completed) return { files: status.result?.ir_files ?? [], paths: status.result?.paths ?? null };
      await wait(GRID_HEATMAP.IR_POLL_MS);
    }
    return null;
  } finally {
    if (!isCancelled()) setPendingJob(key, null);
  }
}

export interface GridPointIR {
  state: GridPointIRState;
  error: string | null;
  /** The point's own sound paths (image sources up to the run's paths order), once its IRs were rendered here. */
  paths: AcousticPathsPayload | null;
}

/**
 * The on-demand IRs of `pointId` (`${gridId}-${index}`) for the simulation card `configId`, whose run
 * mapped the sources `sourceIds`. `enabled` false (the share view) only reports what the card holds.
 */
export function useGridPointIR(
  configId: string,
  simulationId: string | null | undefined,
  pointId: string | null,
  sourceIds: readonly string[],
  enabled: boolean,
  displayNames?: { sources?: Record<string, string>; receivers?: Record<string, string> },
): GridPointIR {
  const [state, setState] = useState<Omit<GridPointIR, 'paths'>>({ state: 'idle', error: null });
  const mapping = useAcousticsSimulationStore((s) => {
    const config = s.simulationConfigs.find((c) => c.id === configId) as { sourceReceiverIRMapping?: SourceReceiverIRMapping } | undefined;
    return config?.sourceReceiverIRMapping;
  });
  const point = pointId ? gridPointOf(pointId) : null;
  const held = !!pointId && holdsPoint(mapping, sourceIds, pointId);
  const sourceKey = sourceIds.join('|');
  const { canSimulate } = usePlan();

  useEffect(() => {
    if (!simulationId || !pointId || !point) { setState({ state: 'idle', error: null }); return; }
    if (held) { setState({ state: 'ready', error: null }); return; }
    if (!enabled) { setState({ state: 'idle', error: null }); return; }
    // A free account: rendering a point's IRs is a simulation, which the backend refuses. Say so on the point.
    if (!canSimulate) { setState({ state: 'error', error: planLockText('simulation') }); return; }
    let cancelled = false;
    const key = `${simulationId}:${pointId}`;
    setState({ state: 'rendering', error: null });
    void (async () => {
      try {
        const found = await filesOf(simulationId, point.gridId, point.index, key, () => cancelled);
        if (cancelled || found === null) return;
        pointPaths.set(key, found.paths);
        // no acoustic analysis: the card's metrics are the heatmap's
        const imported = await importPyroomIRFiles(simulationId, found.files, undefined, displayNames?.sources, displayNames?.receivers, 'pyroomacoustics', false);
        if (cancelled) return;
        if (imported.importedCount < found.files.length) {
          throw new Error(`Imported ${imported.importedCount} of the point's ${found.files.length} IRs`);
        }
        const store = useAcousticsSimulationStore.getState();
        const index = store.simulationConfigs.findIndex((c) => c.id === configId);
        if (index < 0) return;
        const current = store.simulationConfigs[index] as { sourceReceiverIRMapping?: SourceReceiverIRMapping; importedIRIds?: string[] };
        const merged: SourceReceiverIRMapping = { ...(current.sourceReceiverIRMapping ?? {}) };
        for (const [sourceId, receivers] of Object.entries(imported.sourceReceiverMapping)) {
          merged[sourceId] = { ...(merged[sourceId] ?? {}), ...receivers };
        }
        const ids = Array.from(new Set([...(current.importedIRIds ?? []), ...imported.importedIRIds]));
        // the config's union type has no common mapping field: the engine cards all carry it
        store.handleUpdateConfig(index, { sourceReceiverIRMapping: merged, importedIRIds: ids } as Parameters<typeof store.handleUpdateConfig>[1]);
        setState({ state: 'ready', error: null });
      } catch (error) {
        if (!cancelled) setState({ state: 'error', error: error instanceof Error ? error.message : 'Could not render the point\'s IRs' });
      }
    })();
    return () => { cancelled = true; };
    // `point` is derived from pointId; the display names only label the imported IRs
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configId, simulationId, pointId, held, enabled, sourceKey, canSimulate]);

  // The point's paths without rendering: its IRs may already be held (a reload, a cached render)
  const [, setPathsLoaded] = useState(0);
  useEffect(() => {
    if (!simulationId || !pointId || !point) return;
    const key = `${simulationId}:${pointId}`;
    if (pointPaths.has(key)) return;
    let cancelled = false;
    void apiService.getGridPointPaths(simulationId, point.gridId, point.index)
      .catch(() => null)
      .then((found) => {
        if (cancelled || pointPaths.get(key)) return;
        pointPaths.set(key, found);
        setPathsLoaded((n) => n + 1);
      });
    return () => { cancelled = true; };
    // `point` is derived from pointId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simulationId, pointId]);

  const paths = simulationId && pointId ? pointPaths.get(`${simulationId}:${pointId}`) ?? null : null;
  return { ...state, paths };
}
