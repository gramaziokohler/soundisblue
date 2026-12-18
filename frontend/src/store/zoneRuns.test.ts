import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
// Minimal in-memory localStorage, installed before the stores are created (vitest runs in Node).
vi.hoisted(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
  });
});
import { useAnalysisStore, useSoundscapeStore } from '@/store';
import { applyRecoveredLlmResult, resumeLlmJob } from './analysisStore';
import { apiService } from '@/services/api';
import type { AnalysisConfig, SceneZoneRun, ScenarioConfig } from '@/types/analysis';
import type { SoundGenerationConfig } from '@/types';
import type { SceneGroup } from '@/types/sceneGroup';

const outline = { polygon: [[0, 0], [4, 0], [4, 4]] as [number, number][], z_min: 0, z_max: 3 };
const groups: SceneGroup[] = [
  { id: 'zone_1', name: 'Kitchen', kind: 'zone', zone: { area: outline, objectIds: [], peopleShare: 0.5 } },
  { id: 'zone_2', name: 'Dining', kind: 'zone', zone: { area: outline, objectIds: [], peopleShare: 0.5 } },
];
const filledSlot: SceneZoneRun = {
  groupId: 'zone_2',
  zoneId: 'zone_2',
  scenarioResult: { scenarios: [], scenarioId: 'scn-2' },
  scenarioId: 'scn-2',
  foleyResult: { scenarios: [], foleyId: 'fol-2' },
  selectedFoleyKeys: ['T__Plates'],
  speechResult: null,
  speechId: null,
};
const halfSlot: SceneZoneRun = {
  ...filledSlot,
  groupId: 'zone_1',
  zoneId: 'zone_1',
  scenarioResult: { scenarios: [], scenarioId: '' },
  scenarioId: null,
  foleyResult: null,
  selectedFoleyKeys: [],
};
const sound = (id: string, sceneGroupId?: string): SoundGenerationConfig =>
  ({ config_id: id, prompt: id, type: 'upload', parentUsageOriginalIndex: 0, sceneGroupId }) as unknown as SoundGenerationConfig;

const card = () => useAnalysisStore.getState().analysisConfigs[0] as ScenarioConfig;
const slotOf = (groupId: string) => card().zoneRuns?.find((r) => r.groupId === groupId);

beforeEach(() => {
  useAnalysisStore.setState({
    analysisConfigs: [{
      type: 'scenario',
      scene_id: 'S0',
      userContext: 'dinner',
      useAnalysisResult: false,
      likeliness: 9,
      timelineDurationMs: 30_000,
      scenarioResult: null,
      scenarioId: null,
      foleyResult: null,
      selectedFoleyKeys: [],
      speechResult: null,
      speechId: null,
      sceneGroups: groups,
      zonesDecision: 'zones',
      zoneRuns: [halfSlot, filledSlot],
      sharedBeds: { beds: [] },
    }] as unknown as AnalysisConfig[],
    analysisResults: [],
  });
  useSoundscapeStore.setState({
    soundConfigs: [sound('kitchen', 'zone_1'), sound('dining', 'zone_2'), sound('shared')],
    generatedSounds: [],
    soundscapeData: [],
  });
});
afterEach(() => {
  useAnalysisStore.getState().handleStopAnalysis();
  vi.restoreAllMocks();
});

describe('zone runs of a scene card', () => {
  it('re-running one zone resets only that slot and its cards', async () => {
    // The scenarist job never answers: the test looks at the state the run starts from.
    const enqueue = vi.spyOn(apiService, 'enqueueLlmJob').mockReturnValue(new Promise(() => {}));
    void useAnalysisStore.getState().handleZonedScenarioAnalyze(0);
    await vi.waitFor(() => expect(enqueue).toHaveBeenCalled());

    expect(slotOf('zone_1')).toMatchObject({ scenarioResult: null, scenarioId: null });
    expect(slotOf('zone_2')).toEqual(filledSlot);
    expect(useSoundscapeStore.getState().soundConfigs.map((c) => c.config_id)).toEqual(['dining', 'shared']);
    // Only the pending zone runs (the shared beds are already there).
    expect(enqueue).toHaveBeenCalledTimes(1);
    const [path, body] = enqueue.mock.calls[0] as [string, { scope?: { zone?: { title: string } } }];
    expect(path).toBe('/api/scenarist');
    expect(body.scope?.zone?.title).toBe('Kitchen');
  });

  it('keeps the card analyzing until its last recovered zone job ends', async () => {
    vi.useFakeTimers();
    try {
      const idle = { completed: false, cancelled: false, error: null, progress: 10, status: 'Writing…' };
      const done = { completed: true, cancelled: false, error: null, progress: 100, status: '', result: { scenario_id: 'scn-1', scenarios: [] } };
      let firstDone = false;
      vi.spyOn(apiService, 'getJobStatus').mockImplementation(async (_type, jobId) =>
        (jobId === 'job-1' && firstDone ? done : idle));
      resumeLlmJob('job-1', 0, 'scenarist', 'zone_1');
      resumeLlmJob('job-2', 0, 'scenarist', 'zone_2');
      await vi.advanceTimersByTimeAsync(2000);
      expect(useAnalysisStore.getState().analyzingConfigIndices.has(0)).toBe(true);

      firstDone = true;
      await vi.advanceTimersByTimeAsync(2000);
      expect(slotOf('zone_1')?.scenarioId).toBe('scn-1');
      // The zone_2 job still runs: the card stays analyzing.
      expect(useAnalysisStore.getState().analyzingConfigIndices.has(0)).toBe(true);
    } finally {
      useAnalysisStore.getState().handleStopAnalysis();
      vi.useRealTimers();
    }
  });
});

describe('recovered zone results', () => {
  it('a recovered foley result lands in the slot its job was started for', () => {
    const sounds = [{ id: 'f1', soundName: 'Cups', description: 'cups', duration: '00:02', timestamps: [], category: 'sound_event', objectsInvolved: [], position: [], spl: '' }];
    applyRecoveredLlmResult('foley', 0, { foley_id: 'fol-2b', sounds }, 'zone_2');

    expect(slotOf('zone_2')?.foleyResult?.foleyId).toBe('fol-2b');
    expect(slotOf('zone_2')?.selectedFoleyKeys).toEqual(['Scenario__Cups']);
    expect(slotOf('zone_1')).toEqual(halfSlot);
    expect(card().foleyResult).toBeNull();
  });

  it('a recovered scenario fills its slot, not the card', () => {
    applyRecoveredLlmResult('scenarist', 0, { scenario_id: 'scn-1', scenarios: [] }, 'zone_1');
    expect(slotOf('zone_1')?.scenarioId).toBe('scn-1');
    expect(card().scenarioId).toBeNull();
  });

  it('a recovered shared-beds result becomes the scene shared beds', () => {
    const bed = { id: 'b1', soundName: 'Hum', description: 'hum', duration: '00:30', timestamps: ['00:00'], category: 'background sound', objectsInvolved: [], position: [], spl: '-44 dBFS' };
    applyRecoveredLlmResult('shared_beds', 0, { kind: 'shared_beds', beds: [bed] });
    expect(card().sharedBeds).toEqual({ beds: [bed] });
  });

  it('drops a result for a slot the scene no longer has', () => {
    applyRecoveredLlmResult('foley', 0, { foley_id: 'x', sounds: [] }, 'zone_9');
    expect(card().zoneRuns).toEqual([halfSlot, filledSlot]);
  });
});
