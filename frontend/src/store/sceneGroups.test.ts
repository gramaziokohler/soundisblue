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
  useSoundscapeStore,
  useUIStore,
} from '@/store';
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
