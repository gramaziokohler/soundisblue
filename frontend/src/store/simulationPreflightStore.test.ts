import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SIMULATION_PREFLIGHT } from '@/utils/constants';
import type { SimulationGeometryRequest } from '@/utils/simulationRequest';
import type { SimulationMeshSettings } from '@/types/simulationPreflight';

const status = vi.fn();
const payload = vi.fn();

vi.mock('@/services/api', () => ({
  apiService: {
    runSimulationPreflight: vi.fn(async () => ({ job_id: 'job-1' })),
    getSimulationPreflightStatus: (...a: unknown[]) => status(...a),
    getSimulationPreflightPayload: (...a: unknown[]) => payload(...a),
    cancelSimulationPreflight: vi.fn(async () => undefined),
  },
}));

import { useSimulationPreflightStore } from './simulationPreflightStore';

const store = () => useSimulationPreflightStore.getState();
const tick = () => vi.advanceTimersByTimeAsync(SIMULATION_PREFLIGHT.POLL_INTERVAL_MS);

const running = (partial: unknown) => ({ progress: 50, status: 'Voxelising', completed: false, cancelled: false, error: null, result: null, partial });

beforeEach(() => {
  vi.useFakeTimers();
  status.mockReset();
  payload.mockReset();
  useSimulationPreflightStore.setState({ entries: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('wave check: mesh issues before the grid', () => {
  it('shows the mesh issues while voxelising, then the merged result and its grid id', async () => {
    const meshStage = { stage: SIMULATION_PREFLIGHT.MESH_CHECKED_STAGE, preflight_id: 'pf-1', n_errors: 0, n_warnings: 1, n_infos: 0 };
    status
      .mockResolvedValueOnce(running(meshStage))
      .mockResolvedValueOnce(running(meshStage))
      .mockResolvedValueOnce({
        progress: 100, status: 'Done', completed: true, cancelled: false, error: null, partial: meshStage,
        result: { preflight_id: 'pf-1', engine: 'pffdtd', n_errors: 1, n_warnings: 1, n_infos: 0, payload_file: 'x', voxel_preview_id: 'pf-1' },
      });
    payload.mockResolvedValueOnce({ issues: [{ code: 'mesh' }] }).mockResolvedValueOnce({ issues: [{ code: 'merged' }] });

    const run = store().runPreflight({
      configId: 'card', engine: 'pffdtd', request: { sourceSoundToPosKey: new Map() } as unknown as SimulationGeometryRequest,
      meshSettings: {} as SimulationMeshSettings, signature: 'sig',
    });
    await tick();
    expect(store().entries.card).toMatchObject({ status: 'running', meshChecked: true, summary: { n_warnings: 1 } });
    expect(store().entries.card.payload).toEqual({ issues: [{ code: 'mesh' }] });
    await tick();
    expect(payload).toHaveBeenCalledTimes(1);   // the mesh payload is fetched once
    await tick();
    const entry = await run;
    expect(entry).toMatchObject({ status: 'done', voxelPreviewId: 'pf-1', summary: { n_errors: 1 } });
    expect(entry.payload).toEqual({ issues: [{ code: 'merged' }] });
  });
});
