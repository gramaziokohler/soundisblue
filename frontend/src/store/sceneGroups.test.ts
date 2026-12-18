import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
// Minimal in-memory localStorage, installed before the stores are created so their persist API exists
// (vitest runs in Node).
vi.hoisted(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v); },
    removeItem: (k: string) => { data.delete(k); },
  });
});
import {
  beginUndoInteraction,
  clearUndoHistory,
  endUndoInteraction,
  globalUndo,
  useAnalysisStore,
  useAudioControlsStore,
  useSceneWorkflowStore,
  useSoundscapeStore,
  useUIStore,
} from '@/store';
import { defaultSceneOptions } from '@/store/sceneWorkflowStore';
import type { AnalysisConfig } from '@/types/analysis';
import type { SoundGenerationConfig } from '@/types';
import type { SceneGroup } from '@/types/sceneGroup';

const kitchen: SceneGroup = { id: 'z1', name: 'Kitchen', kind: 'zone' };
const mine: SceneGroup = { id: 'c1', name: 'Mine', kind: 'custom' };

const sound = (id: string, parent: number, sceneGroupId?: string): SoundGenerationConfig =>
  ({ config_id: id, prompt: '', type: 'upload', parentUsageOriginalIndex: parent, sceneGroupId }) as unknown as SoundGenerationConfig;

function interact(fn: () => void) {
  beginUndoInteraction();
  fn();
  endUndoInteraction();
  vi.runAllTimers();
}

beforeEach(() => {
  vi.useFakeTimers();
  useAnalysisStore.setState({
    analysisConfigs: [
      { type: 'scenario', scene_id: 'S0', sceneGroups: [kitchen] },
      { type: 'scenario', scene_id: 'S1' },
    ] as unknown as AnalysisConfig[],
    analysisResults: [],
  });
  useSoundscapeStore.setState({
    soundConfigs: [sound('a', 0, 'z1'), sound('b', 0), sound('c', 1, 'z1')],
    generatedSounds: [],
    soundscapeData: [],
  });
  useAudioControlsStore.setState({ mutedGroups: new Set(), soloedGroups: new Set(), groupVolumesDb: {} });
  clearUndoHistory();
  vi.runAllTimers();
});
afterEach(() => {
  vi.runAllTimers();
  vi.useRealTimers();
});

describe('scene group actions', () => {
  it('adds and renames a group on the scene card', () => {
    interact(() => useAnalysisStore.getState().addSceneGroup(0, mine));
    interact(() => useAnalysisStore.getState().renameSceneGroup(0, 'c1', 'Terrace'));
    expect(useAnalysisStore.getState().analysisConfigs[0].sceneGroups).toEqual([kitchen, { ...mine, name: 'Terrace' }]);
  });

  it('moves cards between groups in one undo step', () => {
    interact(() => useSoundscapeStore.getState().setSoundSceneGroup([0, 1], 'c1'));
    expect(useSoundscapeStore.getState().soundConfigs.map((c) => c.sceneGroupId)).toEqual(['c1', 'c1', 'z1']);
    interact(() => useSoundscapeStore.getState().setSoundSceneGroup([0], undefined));
    expect(useSoundscapeStore.getState().soundConfigs[0].sceneGroupId).toBeUndefined();
    globalUndo(); vi.runAllTimers();
    expect(useSoundscapeStore.getState().soundConfigs.map((c) => c.sceneGroupId)).toEqual(['c1', 'c1', 'z1']);
  });

  it('removing a group sends its cards back to Shared and drops its mix state, in one undo step', () => {
    useAudioControlsStore.setState({ mutedGroups: new Set(['S0::z1', 'S1::shared']), groupVolumesDb: { 'S0::z1': -6 } });
    clearUndoHistory();
    vi.runAllTimers();

    interact(() => useAnalysisStore.getState().removeSceneGroup(0, 'z1'));
    expect(useAnalysisStore.getState().analysisConfigs[0].sceneGroups).toEqual([]);
    // Only the scene's own card leaves z1; scene S1 has no group z1 and keeps its card untouched.
    expect(useSoundscapeStore.getState().soundConfigs.map((c) => c.sceneGroupId)).toEqual([undefined, undefined, 'z1']);
    expect([...useAudioControlsStore.getState().mutedGroups]).toEqual(['S1::shared']);
    expect(useAudioControlsStore.getState().groupVolumesDb).toEqual({});

    globalUndo(); vi.runAllTimers();
    expect(useAnalysisStore.getState().analysisConfigs[0].sceneGroups).toEqual([kitchen]);
    expect(useSoundscapeStore.getState().soundConfigs[0].sceneGroupId).toBe('z1');
    expect(useAudioControlsStore.getState().groupVolumesDb).toEqual({ 'S0::z1': -6 });
  });

  it('removing the last group drops every group key of the scene (its Shared mute too)', () => {
    useAudioControlsStore.setState({ mutedGroups: new Set(['S0::shared', 'S1::shared']), soloedGroups: new Set(['S0::z1']) });
    interact(() => useAnalysisStore.getState().removeSceneGroup(0, 'z1'));
    expect([...useAudioControlsStore.getState().mutedGroups]).toEqual(['S1::shared']);
    expect(useAudioControlsStore.getState().soloedGroups.size).toBe(0);
  });

  it('removing one group of several keeps the Shared key', () => {
    useAnalysisStore.getState().handleUpdateConfig(0, { sceneGroups: [kitchen, mine] });
    useAudioControlsStore.setState({ mutedGroups: new Set(['S0::shared', 'S0::z1', 'S0::c1']) });
    interact(() => useAnalysisStore.getState().removeSceneGroup(0, 'z1'));
    expect([...useAudioControlsStore.getState().mutedGroups]).toEqual(['S0::shared', 'S0::c1']);
  });

  it('resetting a split scene drops the mix state of its zone groups, in one undo step with the card', () => {
    const lounge: SceneGroup = { id: 'z2', name: 'Lounge', kind: 'zone' };
    const slot = (groupId: string) => ({
      groupId, zoneId: groupId, scenarioResult: null, scenarioId: `scn-${groupId}`, foleyResult: null, selectedFoleyKeys: [], speechResult: null, speechId: null,
    });
    useAnalysisStore.getState().handleUpdateConfig(0, {
      sceneGroups: [kitchen, lounge, mine], zoneRuns: [slot('z1'), slot('z2')], zonesDecision: 'zones',
      scenarioResult: null, scenarioId: null, foleyResult: null, speechResult: null, orchestrateResult: null,
    } as Partial<AnalysisConfig>);
    useAudioControlsStore.setState({ mutedGroups: new Set(['S0::shared', 'S0::z1', 'S0::c1']), groupVolumesDb: { 'S0::z2': -3 } });
    clearUndoHistory();
    vi.runAllTimers();

    interact(() => useAnalysisStore.getState().handleReset(0));
    expect(useAnalysisStore.getState().analysisConfigs[0].sceneGroups).toEqual([mine]);
    expect([...useAudioControlsStore.getState().mutedGroups]).toEqual(['S0::shared', 'S0::c1']);
    expect(useAudioControlsStore.getState().groupVolumesDb).toEqual({});

    globalUndo(); vi.runAllTimers();
    expect(useAnalysisStore.getState().analysisConfigs[0].sceneGroups).toEqual([kitchen, lounge, mine]);
    expect(useAudioControlsStore.getState().groupVolumesDb).toEqual({ 'S0::z2': -3 });
  });

  it('resetting a split scene with no other group drops every group key of the scene', () => {
    const slot = { groupId: 'z1', zoneId: 'z1', scenarioResult: null, scenarioId: 'scn', foleyResult: null, selectedFoleyKeys: [], speechResult: null, speechId: null };
    useAnalysisStore.getState().handleUpdateConfig(0, {
      zoneRuns: [slot], zonesDecision: 'zones', scenarioResult: null, scenarioId: null, foleyResult: null, speechResult: null, orchestrateResult: null,
    } as Partial<AnalysisConfig>);
    useAudioControlsStore.setState({ mutedGroups: new Set(['S0::shared', 'S1::shared']) });
    interact(() => useAnalysisStore.getState().handleReset(0));
    expect([...useAudioControlsStore.getState().mutedGroups]).toEqual(['S1::shared']);
  });

  it('"One scene for all" on the zones step drops the stale group keys of a scene left with Shared only', () => {
    useAnalysisStore.getState().handleUpdateConfig(1, { sceneGroups: [] });
    useSceneWorkflowStore.setState({
      runs: {
        1: {
          runId: 'r1', startedAt: 0, usageIndex: 1, contextIndex: 0, options: defaultSceneOptions(),
          status: 'awaiting', step: 'zones', reusedSteps: [], error: null, zoneProposals: [],
        },
      },
    });
    useAudioControlsStore.setState({ mutedGroups: new Set(['S0::z1', 'S1::shared']) });
    useSceneWorkflowStore.getState().confirmZones(1, 'single');
    expect(useAnalysisStore.getState().analysisConfigs[1]).toMatchObject({ zonesDecision: 'single' });
    expect([...useAudioControlsStore.getState().mutedGroups]).toEqual(['S0::z1']);
    useSceneWorkflowStore.setState({ runs: {} });
  });
});

describe('group mute / solo / volume', () => {
  it('mute and solo of a group exclude each other', () => {
    const audio = useAudioControlsStore.getState();
    audio.toggleGroupMute('S0::z1');
    expect(useAudioControlsStore.getState().mutedGroups.has('S0::z1')).toBe(true);
    audio.toggleGroupSolo('S0::z1');
    expect(useAudioControlsStore.getState().mutedGroups.has('S0::z1')).toBe(false);
    expect(useAudioControlsStore.getState().soloedGroups.has('S0::z1')).toBe(true);
    audio.toggleGroupSolo('S0::z1');
    expect(useAudioControlsStore.getState().soloedGroups.size).toBe(0);
  });

  it('a 0 dB group volume is not stored', () => {
    const audio = useAudioControlsStore.getState();
    audio.setGroupVolumeDb('S0::z1', -3);
    expect(useAudioControlsStore.getState().groupVolumesDb).toEqual({ 'S0::z1': -3 });
    audio.setGroupVolumeDb('S0::z1', 0);
    expect(useAudioControlsStore.getState().groupVolumesDb).toEqual({});
  });

  it('restores and persists the group state as arrays', () => {
    useAudioControlsStore.getState().restoreSceneGroupMix(['S0::z1'], ['S1::shared'], { 'S0::z1': -2 });
    const audio = useAudioControlsStore.getState();
    expect(audio.mutedGroups).toEqual(new Set(['S0::z1']));
    expect(audio.soloedGroups).toEqual(new Set(['S1::shared']));
    const persisted = useAudioControlsStore.persist.getOptions().partialize?.(audio) as Record<string, unknown>;
    expect(persisted.mutedGroups).toEqual(['S0::z1']);
    expect(persisted.soloedGroups).toEqual(['S1::shared']);
    expect(persisted.groupVolumesDb).toEqual({ 'S0::z1': -2 });
  });

  it('removing a scene card drops the group state of that scene only', () => {
    useAudioControlsStore.getState().restoreSceneGroupMix(['S0::z1', 'S1::shared'], [], { 'S0::shared': 2 });
    useAnalysisStore.getState().handleRemoveConfig(0);
    expect([...useAudioControlsStore.getState().mutedGroups]).toEqual(['S1::shared']);
    expect(useAudioControlsStore.getState().groupVolumesDb).toEqual({});
  });
});

describe('scene group view state', () => {
  it('collapse is persisted and hover is not', () => {
    const ui = useUIStore.getState();
    ui.toggleSceneGroupCollapsed('S0::z1');
    expect(useUIStore.getState().collapsedSceneGroups).toEqual({ 'S0::z1': true });
    ui.setHoveredSceneGroupKey('S0::z1');
    const persisted = useUIStore.persist.getOptions().partialize?.(useUIStore.getState()) as Record<string, unknown>;
    expect(persisted.collapsedSceneGroups).toEqual({ 'S0::z1': true });
    expect('hoveredSceneGroupKey' in persisted).toBe(false);
    ui.toggleSceneGroupCollapsed('S0::z1');
    expect(useUIStore.getState().collapsedSceneGroups).toEqual({});
  });
});
