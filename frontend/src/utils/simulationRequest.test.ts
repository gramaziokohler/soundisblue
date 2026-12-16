import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
vi.mock('@/utils/acousticMetrics', () => ({
  importPffdtdIRFiles: async () => ({
    importedCount: 1, importedIRIds: ['ir1'], importedIRMetadataList: [{}], sourceReceiverMapping: {},
  }),
  buildPffdtdSimulationResultsText: async () => 'results',
}));
import { apiService } from '@/services/api';
import { useAcousticLayerStore, useModelStore } from '@/store';
import { setAcousticLayerAllIds } from '@/store/speckleStore';
import { defaultHybridSettings } from '@/lib/acoustics/hybrid';
import { runHybridSimulation } from '@/components/layout/sidebar/acoustics/runHybridSimulation';
import { runPffdtdSimulation } from '@/components/layout/sidebar/acoustics/runPffdtdSimulation';
import type { HybridSimulationConfig, PffdtdSimulationConfig, SimulationConfig } from '@/types/acoustics';
import type { SimulationMeshSettings } from '@/types/simulationPreflight';
import { PFFDTD } from '@/utils/constants';
import { buildCardGeometryRequest, simulationRequestSignature, type SimulationGeometryRequest } from './simulationRequest';

const PROJECT = '0123456789abcdef';
const MESH: SimulationMeshSettings = {
  weld_tolerance_mm: 1, merge_coplanar: true, coplanar_angle_deg: 1, coplanar_distance_mm: 1,
  detect_two_sided: true, visibility_quality: 'standard',
};

type ModelState = ReturnType<typeof useModelStore.getState>;

/** The open project's model: what the viewer holds, and the older version the user opened, if any. */
function openModel(loadedRevision: number | null, viewedRevision: number | null = null): void {
  useModelStore.setState({
    project: { project_id: PROJECT } as ModelState['project'],
    manifest: {} as ModelState['manifest'],
    headRevision: 7,
    loadedRevision,
    viewedRevision,
  });
}

const card = (fields: object = {}) => ({
  id: 'c1', type: 'pyroomacoustics', display_name: 'Run', state: 'before-simulation', settings: {},
  speckleMaterialAssignments: { wall: 'pyroom_brick' }, ...fields,
}) as unknown as SimulationConfig;

const build = (config = card()) => buildCardGeometryRequest(config, {
  receivers: [{ id: 'r1', position: [1, 1, 1] }],
  sounds: [{ id: 's1', position: [2, 2, 1], prompt_index: 0, copy_index: 0 }],
  selectedVariants: {},
});

function built(config?: SimulationConfig): SimulationGeometryRequest {
  const result = build(config);
  if (!result.ok) throw new Error(result.error);
  return result.request;
}

beforeEach(() => {
  vi.restoreAllMocks();
  useModelStore.setState(useModelStore.getInitialState(), true);
  useAcousticLayerStore.setState(useAcousticLayerStore.getInitialState(), true);
  setAcousticLayerAllIds([]);
});

describe('buildCardGeometryRequest', () => {
  it('names the open project and the revision the viewer holds, not a newer head', () => {
    openModel(6);
    expect(built()).toMatchObject({ projectId: PROJECT, modelRevision: 6, objectMaterials: { wall: 'brick' } });
  });

  it('runs on the older version the user opened', () => {
    openModel(3, 3);
    expect(built().modelRevision).toBe(3);
  });

  it('waits while the viewer still holds another version than the one just opened', () => {
    openModel(7, 3); // its region and material ids are those of 7
    expect(build()).toEqual({ ok: false, error: 'The model is still loading' });
  });

  it('says what is missing when there is no model to run on', () => {
    expect(build()).toEqual({ ok: false, error: 'Open a model first' }); // the sandbox room
    openModel(null);
    expect(build()).toEqual({ ok: false, error: 'The model is still loading' });
    useModelStore.setState({ manifest: null });
    expect(build()).toEqual({ ok: false, error: 'Open a model first' }); // a project without a model
  });

  it('simulates a linked sound at its position plus its simulation offset', () => {
    openModel(6);
    const result = buildCardGeometryRequest(card(), {
      receivers: [{ id: 'r1', position: [1, 1, 1] }],
      sounds: [{ id: 's1', position: [2, 2, 1], simulation_offset: [0, 0, 0.3], prompt_index: 0, copy_index: 0 }],
      selectedVariants: {},
    });
    if (!result.ok) throw new Error(result.error);
    expect(result.request.sourceReceiverPairs[0].source_position).toEqual([2, 2, 1.3]);
    expect([...result.request.uniqueSourcePositions.values()]).toEqual([[2, 2, 1.3]]);
  });

  it('sends object ids as the manifest has them', () => {
    openModel(6);
    setAcousticLayerAllIds(['wall', 'wall#2', 'wall', '']);
    expect(built().geometryObjectIds).toEqual(['wall', 'wall#2']);
  });

  it('gives another signature per revision, so a geometry check of another version is outdated', () => {
    openModel(6);
    const sign = () => simulationRequestSignature('pyroomacoustics', built(), MESH);
    const before = sign();
    expect(sign()).toBe(before);
    openModel(5, 5);
    expect(sign()).not.toBe(before);
  });
});

describe('what reaches the server', () => {
  /** The URL and form of the one request `call` sends. */
  async function sent(call: () => Promise<unknown>): Promise<{ path: string; form: FormData }> {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ job_id: 'j', position: 1, total: 1 }), { status: 200 }));
    await call();
    const [url, init] = fetchMock.mock.calls[0];
    return { path: new URL(String(url)).pathname, form: init?.body as FormData };
  }

  const geometric = { max_order: 2, ray_tracing: true, air_absorption: true, n_rays: 10, simulation_mode: 'mono' };
  const calls: Record<string, (r: SimulationGeometryRequest) => Promise<unknown>> = {
    '/api/pyroomacoustics/run-simulation': (r) => apiService.runPyroomacousticsSimulation(r, 'Run', geometric, MESH),
    '/api/pffdtd/run-simulation': (r) => apiService.runPffdtdSimulation(
      r, 'Run', { fmax: 500, ppw: 10 } as PffdtdSimulationConfig['settings'], MESH),
    '/api/hybrid/run-simulation': (r) => apiService.runHybridSimulation(r, 'Run', defaultHybridSettings(), 343, MESH),
    '/api/simulation/preflight': (r) => apiService.runSimulationPreflight({
      engine: 'pyroomacoustics', request: r, meshSettings: MESH }),
    '/api/pffdtd/voxel-preview': (r) => apiService.runPffdtdVoxelPreview(
      r, { fmax: 500, ppw: 10, precision: 'single' }, MESH),
  };

  it.each(Object.keys(calls))('%s gets the project and the revision', async (expectedPath) => {
    openModel(3, 3);
    setAcousticLayerAllIds(['wall']);
    const request = built();
    const { path, form } = await sent(() => calls[expectedPath](request));
    expect(path).toBe(expectedPath);
    expect(Object.fromEntries(form)).toMatchObject({
      project_id: PROJECT,
      model_revision: '3',
      object_materials: '{"wall":"brick"}',
      geometry_object_ids: '["wall"]',
      mesh_settings: JSON.stringify(MESH),
    });
    expect([...form.keys()].filter((k) => k.includes('speckle') || k === 'model_id')).toEqual([]);
    expect(new Set(form.keys()).size).toBe([...form.keys()].length); // no field twice
  });
});

describe('what a finished run leaves on its card', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it.each(['pffdtd', 'hybrid'] as const)('a %s card keeps the revision it was started on', async (type) => {
    vi.spyOn(apiService, 'runPffdtdSimulation').mockResolvedValue({ job_id: 'j', position: 1, total: 1 });
    vi.spyOn(apiService, 'runHybridSimulation').mockResolvedValue({ job_id: 'j', position: 1, total: 1 });
    const published = vi.spyOn(apiService, 'setJobClientMeta').mockResolvedValue(undefined);
    vi.spyOn(apiService, 'getPffdtdSimulationStatus').mockResolvedValue({
      progress: 100, status: 'Completed', completed: true, cancelled: false, error: null, partial: null,
      queue_position: null, queue_total: null, result: { simulation_id: 'sim', ir_files: ['a.wav'] },
    } as unknown as Awaited<ReturnType<typeof apiService.getPffdtdSimulationStatus>>);
    openModel(3, 3);
    const config = card({ type });
    const patches: Partial<SimulationConfig>[] = [];
    const deps = {
      index: 0, request: built(config), update: (_: number, patch: Partial<SimulationConfig>) => patches.push(patch),
      pollIntervals: new Map(), receivers: [], gridListenerSnapshot: [],
    };
    await (type === 'hybrid'
      ? runHybridSimulation({ ...deps, config: config as HybridSimulationConfig, room: null })
      : runPffdtdSimulation({ ...deps, config: config as PffdtdSimulationConfig }));
    expect(published).toHaveBeenCalledWith('j', expect.objectContaining({ modelRevision: 3, projectId: PROJECT }));

    useModelStore.setState({ loadedRevision: 8, viewedRevision: null }); // another version is on screen by then
    await vi.advanceTimersByTimeAsync(PFFDTD.STATUS_POLL_INTERVAL_MS);
    expect(patches.find((p) => p.state === 'completed')).toMatchObject({ simulatedRevision: 3 });
  });
});
