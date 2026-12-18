import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PFFDTD } from '@/utils/constants';
import type { SimulationGeometryRequest } from '@/utils/simulationRequest';
import type { SimulationMeshSettings } from '@/types/simulationPreflight';

vi.mock('@/services/api', () => ({
  apiService: {
    runPffdtdVoxelPreview: vi.fn(async () => ({ job_id: 'job-1' })),
    getPffdtdVoxelPreviewStatus: vi.fn(async () => ({ completed: true, result: { preview_id: 'p1' } })),
    getPffdtdVoxelPreview: vi.fn(async () => ({ preview_id: 'p1', n_points: 0 })),
    getPffdtdVoxelPoints: vi.fn(),
    cancelPffdtdVoxelPreview: vi.fn(async () => undefined),
  },
}));

import { usePffdtdVisualsStore } from './pffdtdVisualsStore';

const store = () => usePffdtdVisualsStore.getState();

/** Run a voxel preview of `configId` to its end (the mocked job completes on the first poll). */
async function finishPreview(configId: string) {
  const run = store().runVoxelPreview({
    configId,
    request: {} as SimulationGeometryRequest,
    fmax: 500,
    ppw: 10,
    precision: 'single',
    meshSettings: {} as SimulationMeshSettings,
    signature: 'sig',
  });
  await vi.advanceTimersByTimeAsync(PFFDTD.PREVIEW_POLL_INTERVAL_MS);
  await run;
}

beforeEach(() => {
  vi.useFakeTimers();
  usePffdtdVisualsStore.setState({ voxelPreviews: {}, mountedVoxelPanels: {} });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('voxel preview auto-show', () => {
  it('flags a finished preview when a panel of its card is mounted', async () => {
    store().registerVoxelPanel('card-1');
    await finishPreview('card-1');
    expect(store().voxelPreviews['card-1']).toMatchObject({ status: 'done', autoShow: true });
    expect(store().consumeAutoShow('card-1')).toBe(true);
    expect(store().consumeAutoShow('card-1')).toBe(false);
  });

  it('does not flag a preview that finishes while no panel of its card is mounted', async () => {
    store().registerVoxelPanel('other-card');
    const unregister = store().registerVoxelPanel('card-1');
    unregister();
    await finishPreview('card-1');
    expect(store().voxelPreviews['card-1']).toMatchObject({ status: 'done', autoShow: false });
    expect(store().consumeAutoShow('card-1')).toBe(false);
  });
});

describe('voxel grid of a wave check', () => {
  it('adopts the grid a geometry check built, with the check signature', async () => {
    store().registerVoxelPanel('card-1');
    await store().adoptVoxelPreview('card-1', 'p1', 'check-sig');
    expect(store().voxelPreviews['card-1']).toMatchObject({ status: 'done', signature: 'check-sig', autoShow: true });
    expect(store().voxelPreviews['card-1'].payload).toMatchObject({ preview_id: 'p1' });
  });

  it('clears the grid and hides its voxels when the check built none', async () => {
    await store().adoptVoxelPreview('card-1', 'p1', 'sig');
    store().setOverlay({ configId: 'card-1', kind: 'voxels', simulationId: null, sourceId: null });
    await store().adoptVoxelPreview('card-1', null, 'sig-2');
    expect(store().voxelPreviews['card-1']).toMatchObject({ status: 'idle', payload: null });
    expect(store().overlay).toBeNull();
  });
});
