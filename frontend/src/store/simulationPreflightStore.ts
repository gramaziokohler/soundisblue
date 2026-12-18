/**
 * Simulation Preflight Store
 *
 * Transient state of the pre-simulation geometry check, keyed by simulation
 * card config id, plus the 3D preview options shared by all cards (view mode,
 * filters, focused issue). Not persisted and not undoable: a preflight is a
 * cheap, derived view of the current inputs, re-run whenever they change.
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { apiService } from '@/services/api';
import { SIMULATION_PREFLIGHT } from '@/utils/constants';
import type { PffdtdPrecision } from '@/types/pffdtd';
import type { SimulationGeometryRequest } from '@/utils/simulationRequest';
import type {
  PreflightEntry,
  PreflightFilters,
  PreflightViewMode,
  SimulationEngine,
  SimulationMeshSettings,
} from '@/types/simulationPreflight';

const EMPTY_ENTRY: PreflightEntry = {
  status: 'idle',
  progress: 0,
  statusText: '',
  error: null,
  jobId: null,
  signature: null,
  engine: null,
  summary: null,
  payload: null,
  meshChecked: false,
  voxelPreviewId: null,
  soundToPosKey: {},
};

const DEFAULT_FILTERS: PreflightFilters = {
  reflectingSide: true,
  backSide: true,
  closed: true,
  open: true,
  shell: true,
  interior: true,
  doubleSided: true,
  skipped: false,
  edges: true,
  openEdges: true,
  leaks: true,
  blockers: true,
  diffractionEdges: false,
};

export interface RunPreflightArgs {
  configId: string;
  engine: SimulationEngine;
  request: SimulationGeometryRequest;
  meshSettings: SimulationMeshSettings;
  signature: string;
  maxOrder?: number;
  rayTracing?: boolean;
  /** PFFDTD: output mode / free mode (run count and refusal of directional sources). */
  simulationMode?: string;
  freeMode?: string;
  /** Geometric engine behind 'pyroomacoustics' and its diffraction model (engine-specific checks). */
  geometricEngine?: string;
  diffraction?: string;
  /** PFFDTD: the card's grid and solver (GPU memory and runtime checks). */
  pffdtd?: { fmax: number; ppw: number; duration: number | null; precision: PffdtdPrecision };
}

export interface SimulationPreflightStoreState {
  entries: Record<string, PreflightEntry>;
  /** Card whose prepared mesh is shown in the 3D view (null = preview hidden). */
  previewConfigId: string | null;
  viewMode: PreflightViewMode;
  filters: PreflightFilters;
  /** Dim the preview so the model stays readable behind it. */
  ghost: boolean;
  focusedIssueId: string | null;
  hoveredIssueId: string | null;
  /** Bumped on every focus request so re-clicking the same issue re-frames it. */
  focusSeq: number;
  /** Fix shown in the 3D view (ghost at the target, arrow from the current spot); null = none. */
  fixPreview: { configId: string; issueId: string } | null;

  /** Run (or re-run) the preflight for a card; resolves with the final entry. */
  runPreflight: (args: RunPreflightArgs) => Promise<PreflightEntry>;
  cancelPreflight: (configId: string) => void;
  setPreviewConfig: (configId: string | null) => void;
  setViewMode: (mode: PreflightViewMode) => void;
  toggleFilter: (key: keyof PreflightFilters) => void;
  setGhost: (ghost: boolean) => void;
  focusIssue: (issueId: string | null) => void;
  hoverIssue: (issueId: string | null) => void;
  /** Show (or with a null issue, hide) the fix of an issue in the 3D view. */
  previewFix: (configId: string, issueId: string | null) => void;
}

/** In-flight poll loops, kept outside React/Zustand state (not serializable). */
const pollers = new Map<string, ReturnType<typeof setInterval>>();

function stopPoller(configId: string): void {
  const timer = pollers.get(configId);
  if (timer) clearInterval(timer);
  pollers.delete(configId);
}

export const useSimulationPreflightStore = create<SimulationPreflightStoreState>()(
  devtools(
    (set, get) => {
      const patch = (configId: string, update: Partial<PreflightEntry>, action: string) =>
        set(
          (s) => ({ entries: { ...s.entries, [configId]: { ...(s.entries[configId] ?? EMPTY_ENTRY), ...update } } }),
          false,
          action,
        );

      /** A re-run or a cancel makes the shown fix obsolete. */
      const clearFixPreviewOf = (configId: string) => {
        if (get().fixPreview?.configId === configId) set({ fixPreview: null }, false, 'preflight/clearFixPreview');
      };

      return {
        entries: {},
        previewConfigId: null,
        viewMode: 'orientation',
        filters: { ...DEFAULT_FILTERS },
        ghost: false,
        focusedIssueId: null,
        hoveredIssueId: null,
        focusSeq: 0,
        fixPreview: null,

        runPreflight: async ({ configId, engine, request, meshSettings, signature, maxOrder, rayTracing, simulationMode, freeMode, geometricEngine, diffraction, pffdtd }) => {
          stopPoller(configId);
          clearFixPreviewOf(configId);
          patch(configId, {
            ...EMPTY_ENTRY,
            status: 'running',
            statusText: 'Submitting geometry check...',
            engine,
            soundToPosKey: Object.fromEntries(request.sourceSoundToPosKey),
          }, 'preflight/start');

          try {
            const { job_id } = await apiService.runSimulationPreflight({
              engine,
              request,
              maxOrder,
              rayTracing,
              meshSettings,
              simulationMode,
              freeMode,
              geometricEngine,
              diffraction,
              pffdtd,
            });
            patch(configId, { jobId: job_id, statusText: 'Queued...' }, 'preflight/queued');

            return await new Promise<PreflightEntry>((resolve) => {
              const finish = (update: Partial<PreflightEntry>, action: string) => {
                stopPoller(configId);
                patch(configId, update, action);
                resolve(get().entries[configId]);
              };
              // A wave check announces its mesh issues before it builds the grid: fetched once, shown while it runs.
              let meshFetch: Promise<void> | null = null;
              const timer = setInterval(async () => {
                try {
                  const st = await apiService.getSimulationPreflightStatus(job_id);
                  if (st.cancelled) return finish({ status: 'idle', statusText: 'Cancelled' }, 'preflight/cancelled');
                  if (st.error) return finish({ status: 'error', error: st.error, statusText: 'Error' }, 'preflight/error');
                  if (!st.completed || !st.result) {
                    patch(configId, { progress: st.progress, statusText: st.status }, 'preflight/progress');
                    const stage = st.partial;
                    if (!meshFetch && stage?.stage === SIMULATION_PREFLIGHT.MESH_CHECKED_STAGE && stage.preflight_id) {
                      const meshSummary = { n_errors: stage.n_errors ?? 0, n_warnings: stage.n_warnings ?? 0, n_infos: stage.n_infos ?? 0 };
                      meshFetch = apiService.getSimulationPreflightPayload(stage.preflight_id).then((payload) => {
                        if (pollers.get(configId) === timer) patch(configId, { payload, summary: meshSummary, meshChecked: true }, 'preflight/meshChecked');
                      });
                      await meshFetch;
                    }
                    return;
                  }
                  stopPoller(configId);
                  const payload = await apiService.getSimulationPreflightPayload(st.result.preflight_id);
                  const { n_errors, n_warnings, n_infos } = st.result;
                  finish({
                    status: 'done',
                    progress: 100,
                    statusText: 'Done',
                    signature,
                    summary: { n_errors, n_warnings, n_infos },
                    payload,
                    meshChecked: false,
                    voxelPreviewId: st.result.voxel_preview_id ?? null,
                  }, 'preflight/done');
                } catch (err) {
                  finish({
                    status: 'error',
                    error: err instanceof Error ? err.message : 'Geometry check failed',
                    statusText: 'Error',
                  }, 'preflight/pollError');
                }
              }, SIMULATION_PREFLIGHT.POLL_INTERVAL_MS);
              pollers.set(configId, timer);
            });
          } catch (err) {
            patch(configId, {
              status: 'error',
              error: err instanceof Error ? err.message : 'Geometry check failed',
              statusText: 'Error',
            }, 'preflight/submitError');
            return get().entries[configId];
          }
        },

        cancelPreflight: (configId) => {
          stopPoller(configId);
          clearFixPreviewOf(configId);
          const jobId = get().entries[configId]?.jobId;
          if (jobId) apiService.cancelSimulationPreflight(jobId).catch(console.warn);
          patch(configId, { status: 'idle', statusText: 'Cancelled' }, 'preflight/cancel');
        },

        setPreviewConfig: (configId) =>
          set({ previewConfigId: configId, focusedIssueId: null, hoveredIssueId: null }, false, 'preflight/preview'),
        setViewMode: (mode) => set({ viewMode: mode }, false, 'preflight/viewMode'),
        toggleFilter: (key) =>
          set((s) => ({ filters: { ...s.filters, [key]: !s.filters[key] } }), false, 'preflight/toggleFilter'),
        setGhost: (ghost) => set({ ghost }, false, 'preflight/ghost'),
        focusIssue: (issueId) =>
          set((s) => ({ focusedIssueId: issueId, focusSeq: s.focusSeq + 1 }), false, 'preflight/focusIssue'),
        hoverIssue: (issueId) => set({ hoveredIssueId: issueId }, false, 'preflight/hoverIssue'),
        previewFix: (configId, issueId) =>
          set({ fixPreview: issueId ? { configId, issueId } : null }, false, 'preflight/previewFix'),
      };
    },
    { name: 'simulationPreflightStore' },
  ),
);
