import { describe, expect, it } from 'vitest';
import {
  buildAnalysisStateSave,
  buildSoundscapeSavePayload,
  restoreAnalysisState,
  restoreSoundscapeState,
} from './soundscape-serializer';
import type { AnalysisConfig } from '@/types/analysis';
import type { SoundscapeData } from '@/types/soundscape';

/** A save written after cards were reordered without remapping prompt_index. */
function staleSave(): SoundscapeData {
  const savedConfig = (index: number, id: string, name: string, type = 'upload') => ({
    index, config_id: id, display_name: name, type, prompt: '', duration: 5, seed_copies: 1, steps: 50,
  });
  const savedEvent = (id: string, configId: string, promptIndex: number, name: string) => ({
    id, config_id: configId, prompt_index: promptIndex, display_name: name,
    audio_filename: `${id}.wav`, position: [0, 0, 0], volume_dbfs: -18, is_uploaded: true,
  });
  return {
    global_settings: { duration: 5, steps: 50, negative_prompt: '', audio_model: 'x' },
    sound_configs: [
      savedConfig(0, 'A', 'Alpha'),
      savedConfig(1, 'B', 'Bravo'),
      savedConfig(2, 'C', 'Charlie', 'text-to-speech'),
    ],
    // A's sound claims card 1, B's claims card 0, C's speech line claims card 0.
    sound_events: [
      savedEvent('a0', 'A', 1, 'Bravo'),
      savedEvent('b0', 'B', 0, 'Alpha'),
      savedEvent('c1', 'C', 1, 'Alpha'),
      savedEvent('c2', 'C', 10, 'Alpha'),
    ],
  } as unknown as SoundscapeData;
}

describe('restoreSoundscapeState', () => {
  it('re-links sounds with a stale prompt_index to their card via config_id', () => {
    const save = staleSave();
    // Speech-line encoding: card 0, line 1 — stale, belongs to card C (index 2).
    (save.sound_events[3] as { prompt_index: number }).prompt_index = 10001;
    const { soundEvents } = restoreSoundscapeState(save, '/audio');
    const byId = Object.fromEntries(soundEvents.map((e) => [e.id, e]));

    expect(byId.a0).toMatchObject({ prompt_index: 0, display_name: 'Alpha' });
    expect(byId.b0).toMatchObject({ prompt_index: 1, display_name: 'Bravo' });
    expect(byId.c1).toMatchObject({ prompt_index: 2, display_name: 'Charlie' });
    expect(byId.c2).toMatchObject({ prompt_index: 20001, display_name: 'Charlie' });
  });

  it('re-attaches an upload card clip from its own sound, not the stale index', () => {
    const { soundConfigs } = restoreSoundscapeState(staleSave(), '/audio');
    expect(soundConfigs[0].uploadedAudioUrl).toBe('/audio/a0.wav');
    expect(soundConfigs[1].uploadedAudioUrl).toBe('/audio/b0.wav');
  });

  it('restores a speech card voice and style', () => {
    const save = staleSave();
    Object.assign(save.sound_configs[2], { voice_name: 'Puck', voice_style: 'whispering' });
    const { soundConfigs } = restoreSoundscapeState(save, '/audio');
    expect(soundConfigs[2]).toMatchObject({ voice_name: 'Puck', voice_style: 'whispering' });
  });

  it('falls back to the orchestrated voice for saves without voice_name', () => {
    const save = staleSave();
    Object.assign(save.sound_configs[2], { orchestrate_meta: { voiceName: 'Fenrir' } });
    expect(restoreSoundscapeState(save, '/audio').soundConfigs[2].voice_name).toBe('Fenrir');
  });
});

describe('scenes saved with the removed sound library', () => {
  it('restores a library card as an upload card that keeps its saved clip', () => {
    const save = staleSave();
    Object.assign(save.sound_configs[0], { type: 'library' });
    const { soundConfigs, soundEvents } = restoreSoundscapeState(save, '/audio');
    expect(soundConfigs[0].type).toBe('upload');
    expect(soundConfigs[0].uploadedAudioUrl).toBe('/audio/a0.wav');
    expect(soundEvents.find((e) => e.id === 'a0')?.url).toBe('/audio/a0.wav');
  });
});

describe('wave-based (PFFDTD) free positioning settings', () => {
  const saveWith = (settings: Record<string, unknown> | undefined): SoundscapeData => ({
    ...staleSave(),
    simulation_configs: [{ id: 'w1', display_name: 'Wave', type: 'pffdtd', state: 'before-simulation', settings }],
  }) as unknown as SoundscapeData;

  const restoredSettings = (settings: Record<string, unknown> | undefined) => {
    const cfg = restoreSoundscapeState(saveWith(settings), '/audio').simulationConfigs[0];
    if (cfg.type !== 'pffdtd') throw new Error('expected a wave-based card');
    return cfg.settings;
  };

  it('restores the free mode and grid spacing', () => {
    expect(restoredSettings({ simulation_mode: 'foa', free_mode: 'source', free_grid_spacing: 0.75 }))
      .toMatchObject({ free_mode: 'source', free_grid_spacing: 0.75 });
  });

  it('defaults older or invalid saves to off at the default spacing', () => {
    expect(restoredSettings({ simulation_mode: 'mono' })).toMatchObject({ free_mode: 'off', free_grid_spacing: 0.5 });
    expect(restoredSettings({ simulation_mode: 'mono', free_mode: 'sideways' })).toMatchObject({ free_mode: 'off' });
  });

  it('keeps the IR length of older saves and follows the room when none is saved', () => {
    // every save before the "Length from the room's decay" toggle holds the length the card ran with
    expect(restoredSettings({ simulation_mode: 'mono', duration: 1.5 })).toMatchObject({ duration: 1.5 });
    expect(restoredSettings({ simulation_mode: 'mono', duration: 99 })).toMatchObject({ duration: 5 });
    expect(restoredSettings({ simulation_mode: 'mono' })).toMatchObject({ duration: null });
  });

  it('keeps the precision a save ran with: double unless it says single', () => {
    expect(restoredSettings({ simulation_mode: 'mono', precision: 'single' })).toMatchObject({ precision: 'single' });
    expect(restoredSettings({ simulation_mode: 'mono' })).toMatchObject({ precision: 'double' });
  });
});

describe('what a scene keeps about its model', () => {
  const saved = (): SoundscapeData => ({
    ...staleSave(),
    simulation_configs: [{
      id: 'w1', display_name: 'Run', type: 'pffdtd', state: 'completed', settings: { simulation_mode: 'mono' }, simulated_revision: 7,
    }],
  }) as unknown as SoundscapeData;

  const roundTrip = (scene: SoundscapeData) => {
    const restored = restoreSoundscapeState(scene, '/audio');
    return buildSoundscapeSavePayload(
      'p1', 'Hall', restored.soundConfigs, restored.soundEvents,
      { duration: 10, steps: 25, negativePrompt: '', audioModel: 'tangoflux', orchestrateSoundsEnabled: false },
      {}, {}, [], [], null, restored.simulationConfigs, null,
    ).soundscape_data;
  };

  it('saves and restores the revision a simulation ran on', () => {
    expect(restoreSoundscapeState(saved(), '/audio').simulationConfigs[0].simulatedRevision).toBe(7);
    expect(roundTrip(saved()).simulation_configs?.[0].simulated_revision).toBe(7);
  });

  it('keeps every link to an object by its id', () => {
    const scene = saved();
    Object.assign(scene.sound_configs[0], {
      entity_index: 0, entity_indices: [0, 1], entity_node_id: 'guid-a', entity_node_ids: ['guid-a', 'guid-b'],
    });
    expect(roundTrip(scene).sound_configs[0].entity_node_ids).toEqual(['guid-a', 'guid-b']);
  });
});

describe('simulation offset of a linked sound', () => {
  const roundTripEvents = (scene: SoundscapeData) => {
    const restored = restoreSoundscapeState(scene, '/audio');
    const payload = buildSoundscapeSavePayload(
      'p1', 'Hall', restored.soundConfigs, restored.soundEvents,
      { duration: 10, steps: 25, negativePrompt: '', audioModel: 'tangoflux', orchestrateSoundsEnabled: false },
      {}, {}, [], [], null, restored.simulationConfigs, null,
    ).soundscape_data;
    return { restored: restored.soundEvents, saved: payload.sound_events };
  };

  it('keeps the offset through a save and a restore', () => {
    const scene = staleSave();
    Object.assign(scene.sound_events[0], { simulation_offset: [0, 0.04, 0] });
    const { restored, saved } = roundTripEvents(scene);
    expect(restored.find((e) => e.id === 'a0')?.simulation_offset).toEqual([0, 0.04, 0]);
    expect(saved.find((e) => e.id === 'a0')?.simulation_offset).toEqual([0, 0.04, 0]);
  });

  it('writes no field for a sound without an offset (older saves restore with none)', () => {
    const { restored, saved } = roundTripEvents(staleSave());
    expect(restored.every((e) => e.simulation_offset === undefined)).toBe(true);
    expect(saved.every((e) => !('simulation_offset' in e) || e.simulation_offset === undefined)).toBe(true);
  });
});

describe('calibrated levels (dB(A) at 1 m)', () => {
  const settings = { duration: 10, steps: 25, negativePrompt: '', audioModel: 'tangoflux', orchestrateSoundsEnabled: false };

  const legacyScene = (): SoundscapeData => {
    const scene = staleSave();
    Object.assign(scene, { version: '1.0' });
    Object.assign(scene.sound_configs[0], { dbfs: -30, category: 'background' });
    Object.assign(scene.sound_configs[1], { dbfs: -12, category: 'background', global_playback: false });
    Object.assign(scene.sound_events[0], { volume_dbfs: -30, current_volume_dbfs: -24 });
    return scene;
  };

  it("reads a '1.0' scene's dBFS levels as dB(A) = dBFS + 98", () => {
    const { soundConfigs, soundEvents, soundVolumes } = restoreSoundscapeState(legacyScene(), '/audio');
    expect(soundConfigs[0].level_dba).toBe(68);
    expect(soundConfigs[1].level_dba).toBe(86);
    const a0 = soundEvents.find((e) => e.id === 'a0');
    expect(a0?.level_dba).toBe(68);
    expect(a0?.current_level_dba).toBe(74);
    expect(soundVolumes.a0).toBe(74);
    // Every other event of the fixture is at -18 dBFS.
    expect(soundEvents.find((e) => e.id === 'b0')?.level_dba).toBe(80);
    // Converted levels wait for their level profile to become true dB(A) (applyLevelProfile).
    expect(soundEvents.every((e) => e.level_from_dbfs === true)).toBe(true);
  });

  it('marks only events whose level was converted from dBFS and that have no profile', () => {
    const scene = legacyScene();
    Object.assign(scene, { version: '1.1' });
    Object.assign(scene.sound_events[0], { level_dba: 46, current_level_dba: 47 });
    Object.assign(scene.sound_events[1], { level_profile: { a_correction_db: -1, octave_db: [] } });
    const { soundEvents } = restoreSoundscapeState(scene, '/audio');
    expect(soundEvents.find((e) => e.id === 'a0')?.level_from_dbfs).toBeUndefined();
    expect(soundEvents.find((e) => e.id === 'b0')?.level_from_dbfs).toBeUndefined();
    expect(soundEvents.find((e) => e.id === 'c1')?.level_from_dbfs).toBe(true);
  });

  it('prefers level_dba over the legacy fields', () => {
    const scene = legacyScene();
    Object.assign(scene, { version: '1.1' });
    Object.assign(scene.sound_configs[0], { level_dba: 45 });
    Object.assign(scene.sound_events[0], { level_dba: 46, current_level_dba: 47 });
    const { soundConfigs, soundEvents, soundVolumes } = restoreSoundscapeState(scene, '/audio');
    expect(soundConfigs[0].level_dba).toBe(45);
    expect(soundEvents.find((e) => e.id === 'a0')?.level_dba).toBe(46);
    expect(soundVolumes.a0).toBe(47);
  });

  it("keeps a '1.0' background bed global when its toggle was unset", () => {
    const scene = legacyScene();
    const { soundConfigs } = restoreSoundscapeState(scene, '/audio');
    expect(soundConfigs[0].global_playback).toBe(true);
    expect(soundConfigs[1].global_playback).toBe(false);
    expect(soundConfigs[2].global_playback).toBeUndefined();
    // A 1.1 scene keeps an unset toggle unset.
    Object.assign(scene, { version: '1.1' });
    expect(restoreSoundscapeState(scene, '/audio').soundConfigs[0].global_playback).toBeUndefined();
  });

  it('treats a scene without a version as 1.0', () => {
    const scene = legacyScene();
    delete (scene as { version?: string }).version;
    expect(restoreSoundscapeState(scene, '/audio').soundConfigs[0].global_playback).toBe(true);
  });

  it('saves level_dba and the legacy dBFS fields, as version 1.1', () => {
    const restored = restoreSoundscapeState(legacyScene(), '/audio');
    const scene = buildSoundscapeSavePayload(
      'p1', 'Hall', restored.soundConfigs, restored.soundEvents, settings,
      restored.soundVolumes, {}, [], [], null, [], null,
    ).soundscape_data;
    expect(scene.version).toBe('1.1');
    expect(scene.sound_configs[0]).toMatchObject({ level_dba: 68, dbfs: -30 });
    const a0 = scene.sound_events.find((e) => e.id === 'a0');
    // a0 still waits for its level profile: saved as legacy dBFS only, so the next load marks it again
    expect(a0).toMatchObject({ volume_dbfs: -30, current_volume_dbfs: -24 });
    expect(a0?.level_dba).toBeUndefined();
    expect(a0?.current_level_dba).toBeUndefined();
    expect(a0 && 'level_from_dbfs' in a0).toBe(false);
    const again = restoreSoundscapeState(scene, '/audio').soundEvents.find((e) => e.id === 'a0');
    expect(again).toMatchObject({ level_dba: 68, current_level_dba: 74, level_from_dbfs: true });
  });

  it('saves level_dba once the level no longer comes from dBFS', () => {
    const restored = restoreSoundscapeState(legacyScene(), '/audio');
    const events = restored.soundEvents.map((e) => ({ ...e, level_from_dbfs: undefined }));
    const a0 = buildSoundscapeSavePayload(
      'p1', 'Hall', restored.soundConfigs, events, settings,
      restored.soundVolumes, {}, [], [], null, [], null,
    ).soundscape_data.sound_events.find((e) => e.id === 'a0');
    expect(a0).toMatchObject({ level_dba: 68, volume_dbfs: -30, current_level_dba: 74, current_volume_dbfs: -24 });
  });

  it('saves and restores the level profile of a sound', () => {
    const scene = legacyScene();
    const profile = { a_correction_db: -1.5, octave_db: [-8, -4, -2, 0, -3, -7, null] };
    Object.assign(scene.sound_events[0], { level_profile: profile });
    const restored = restoreSoundscapeState(scene, '/audio');
    expect(restored.soundEvents.find((e) => e.id === 'a0')?.level_profile).toEqual(profile);
    const saved = buildSoundscapeSavePayload(
      'p1', 'Hall', restored.soundConfigs, restored.soundEvents, settings,
      {}, {}, [], [], null, [], null,
    ).soundscape_data;
    expect(saved.sound_events.find((e) => e.id === 'a0')?.level_profile).toEqual(profile);
  });

  it('reads an absent listening gain as 0 dB and round-trips a set one', () => {
    expect(restoreSoundscapeState(legacyScene(), '/audio').globalSettings.listeningGainDb).toBe(0);
    const restored = restoreSoundscapeState(legacyScene(), '/audio');
    const saved = buildSoundscapeSavePayload(
      'p1', 'Hall', restored.soundConfigs, restored.soundEvents, { ...settings, listeningGainDb: 20 },
      {}, {}, [], [], null, [], null,
    ).soundscape_data;
    expect(saved.global_settings.listening_gain_db).toBe(20);
    expect(restoreSoundscapeState(saved, '/audio').globalSettings.listeningGainDb).toBe(20);
  });
});

describe('scope and photo viewpoint of a scene card', () => {
  const scenario = (over: Record<string, unknown> = {}) =>
    ({ type: 'scenario', display_name: 'Morning', userContext: 'coffee', ...over }) as unknown as AnalysisConfig;
  const outline = { polygon: [[0, 0], [4, 0], [4, 3]] as [number, number][], z_min: 0, z_max: 3 };

  it('round-trips the scope and the linked listener', () => {
    const card = scenario({ sceneScope: { objectIds: ['a', 'b'], area: outline }, viewpointListenerId: 'r1' });
    const { analysis_state } = buildAnalysisStateSave([card], [], 0);
    expect(analysis_state.configs[0].sceneScope).toEqual({ objectIds: ['a', 'b'], area: outline });
    expect(analysis_state.configs[0].viewpointListenerId).toBe('r1');

    const restored = restoreAnalysisState(analysis_state).analysisConfigs[0];
    expect(restored.type === 'scenario' && restored.sceneScope).toEqual({ objectIds: ['a', 'b'], area: outline });
    expect(restored.type === 'scenario' && restored.viewpointListenerId).toBe('r1');
  });

  it('writes no key for a whole-model scene without a viewpoint', () => {
    const { analysis_state } = buildAnalysisStateSave([scenario({ viewpointListenerId: null })], [], 0);
    expect('sceneScope' in analysis_state.configs[0]).toBe(false);
    expect('viewpointListenerId' in analysis_state.configs[0]).toBe(false);
    const restored = restoreAnalysisState(analysis_state).analysisConfigs[0];
    expect('sceneScope' in restored).toBe(false);
    expect('viewpointListenerId' in restored).toBe(false);
  });
});

describe('sound groups of a scene', () => {
  const area = { polygon: [[0, 0], [4, 0], [4, 3]] as [number, number][], z_min: 0, z_max: 3 };
  const groups = [
    { id: 'z1', name: 'Kitchen', kind: 'zone' as const, zone: { area, objectIds: ['o1'], peopleShare: 0.5 } },
    { id: 'c1', name: 'Mine', kind: 'custom' as const },
  ];
  const settings = { duration: 10, steps: 25, negativePrompt: '', audioModel: 'tangoflux', orchestrateSoundsEnabled: false };

  it('round-trips the groups, each card group and the group mute / solo / volume', () => {
    const card = { type: 'scenario', display_name: 'Morning', scene_id: 'S1', sceneGroups: groups } as unknown as AnalysisConfig;
    const { analysis_state } = buildAnalysisStateSave([card], [], 0);
    expect(analysis_state.configs[0].sceneGroups).toEqual(groups);
    const restoredCard = restoreAnalysisState(analysis_state).analysisConfigs[0];
    expect(restoredCard.sceneGroups).toEqual(groups);

    const restored = restoreSoundscapeState(staleSave(), '/audio');
    restored.soundConfigs[0].sceneGroupId = 'z1';
    restored.soundConfigs[1].sceneGroupId = 'c1';
    const saved = buildSoundscapeSavePayload(
      'p1', 'Hall', restored.soundConfigs, restored.soundEvents, settings,
      {}, {}, [], [], null, [], null, undefined, {}, {}, [], [], {}, {}, {}, null,
      { mutedSceneGroups: ['S1::z1'], soloedSceneGroups: ['S1::c1'], sceneGroupVolumesDb: { 'S1::shared': -4 } },
    ).soundscape_data;
    expect(saved.sound_configs.map((c) => c.scene_group_id)).toEqual(['z1', 'c1', undefined]);
    expect(saved.muted_scene_groups).toEqual(['S1::z1']);
    expect(saved.soloed_scene_groups).toEqual(['S1::c1']);
    expect(saved.scene_group_volumes_db).toEqual({ 'S1::shared': -4 });

    const again = restoreSoundscapeState(saved, '/audio');
    expect(again.soundConfigs.map((c) => c.sceneGroupId)).toEqual(['z1', 'c1', undefined]);
    expect(again.mutedSceneGroups).toEqual(['S1::z1']);
    expect(again.soloedSceneGroups).toEqual(['S1::c1']);
    expect(again.sceneGroupVolumesDb).toEqual({ 'S1::shared': -4 });
  });

  it('restores an older save as the Shared group with no group state', () => {
    const restored = restoreSoundscapeState(staleSave(), '/audio');
    expect(restored.soundConfigs.every((c) => c.sceneGroupId === undefined)).toBe(true);
    expect(restored.mutedSceneGroups).toEqual([]);
    expect(restored.soloedSceneGroups).toEqual([]);
    expect(restored.sceneGroupVolumesDb).toEqual({});
  });

  it('writes no group key when there is nothing to save', () => {
    const card = { type: 'scenario', display_name: 'Morning', scene_id: 'S1' } as unknown as AnalysisConfig;
    const { analysis_state } = buildAnalysisStateSave([card, { ...card, sceneGroups: [] } as AnalysisConfig], [], 0);
    expect(analysis_state.configs.every((c) => !('sceneGroups' in c))).toBe(true);
    expect('sceneGroups' in restoreAnalysisState(analysis_state).analysisConfigs[0]).toBe(false);

    const restored = restoreSoundscapeState(staleSave(), '/audio');
    const saved = buildSoundscapeSavePayload(
      'p1', 'Hall', restored.soundConfigs, restored.soundEvents, settings,
      {}, {}, [], [], null, [], null, undefined, {}, {}, [], [], {}, {}, {}, null,
      { mutedSceneGroups: [], soloedSceneGroups: [], sceneGroupVolumesDb: {} },
    ).soundscape_data;
    expect(saved.sound_configs.every((c) => !('scene_group_id' in c) || c.scene_group_id === undefined)).toBe(true);
    expect(saved.muted_scene_groups).toBeUndefined();
    expect(saved.soloed_scene_groups).toBeUndefined();
    expect(saved.scene_group_volumes_db).toBeUndefined();
  });
});

describe('zones of a space and the zone runs of a scene', () => {
  const outline = { polygon: [[0, 0], [4, 0], [4, 3]] as [number, number][], z_min: 0, z_max: 3 };
  const zones = [
    { id: 'zone_1', title: 'Kitchen', typology: 'kitchen', object_ids: ['k1'], people_share: 0.3, outline },
    { id: 'zone_2', title: 'Dining', typology: 'dining room', object_ids: ['d1', 'd2'], people_share: 0.7, outline },
  ];
  const slot = (groupId: string, scenarioId: string, foleyId: string) => ({
    groupId,
    zoneId: groupId,
    scenarioResult: { scenarios: [], scenarioId },
    scenarioId,
    foleyResult: { scenarios: [], foleyId },
    selectedFoleyKeys: ['T__Cups'],
    speechResult: { speeches: [], speechId: `${foleyId}-sp` },
    speechId: `${foleyId}-sp`,
  });
  const bed = {
    id: 'bed_1', soundName: 'Room tone', description: 'hum', duration: '00:30', timestamps: ['00:00'],
    category: 'background sound', objectsInvolved: [], position: [1, 1, 1.5], spl: '-44 dBFS', spatial: false, copyCount: 1,
  };

  it('round-trips the analysis zones', () => {
    const card = {
      type: 'model-analysis', display_name: 'Space',
      analysisResult: { analysisId: 'an-1', architecturalObjects: [], spaceTitle: 'Restaurant', zones },
    } as unknown as AnalysisConfig;
    const { analysis_state } = buildAnalysisStateSave([card], [], 0);
    expect(analysis_state.configs[0].analysisResult?.zones).toEqual(zones);
    const restored = restoreAnalysisState(analysis_state).analysisConfigs[0];
    expect(restored.type === 'model-analysis' && restored.analysisResult?.zones).toEqual(zones);
  });

  it('keeps the scenario file of a single scene and lists no foley id (foley results live on the card)', () => {
    const card = {
      type: 'scenario', display_name: 'Office', scenarioId: 'scn-0',
      foleyResult: { scenarios: [], foleyId: 'fol-0' },
    } as unknown as AnalysisConfig;
    expect(buildAnalysisStateSave([card], [], 0).scenario_ids).toEqual(['scn-0']);
  });

  it('round-trips the zone slots, the decision and the shared beds, and keeps every zone scenario file', () => {
    const runs = [slot('zone_1', 'scn-1', 'fol-1'), slot('zone_2', 'scn-2', 'fol-2')];
    const card = {
      type: 'scenario', display_name: 'Dinner', scenarioId: null,
      zoneRuns: runs, zonesDecision: 'zones', sharedBeds: { beds: [bed], done: false },
    } as unknown as AnalysisConfig;
    const { analysis_state, scenario_ids } = buildAnalysisStateSave([card], [], 0);
    expect(scenario_ids).toEqual(['scn-1', 'scn-2']);

    const restored = restoreAnalysisState(analysis_state).analysisConfigs[0];
    expect(restored.type === 'scenario' && restored.zoneRuns).toEqual(runs);
    expect(restored.type === 'scenario' && restored.zonesDecision).toBe('zones');
    // `done` false (only the crowd bed, say) survives a reload, so a resume asks the shared-beds agent again.
    expect(restored.type === 'scenario' && restored.sharedBeds).toEqual({ beds: [bed], done: false });
  });

  it('reads shared beds saved without `done` as not done', () => {
    const card = { type: 'scenario', display_name: 'Dinner', zoneRuns: [slot('zone_1', 'scn-1', 'fol-1')], sharedBeds: { beds: [bed], done: true } } as unknown as AnalysisConfig;
    const { analysis_state } = buildAnalysisStateSave([card], [], 0);
    delete analysis_state.configs[0].sharedBeds?.done;
    const restored = restoreAnalysisState(analysis_state).analysisConfigs[0];
    expect(restored.type === 'scenario' && restored.sharedBeds).toEqual({ beds: [bed], done: false });
  });

  it('writes no zone key for a scene that was never split', () => {
    const card = { type: 'scenario', display_name: 'Dinner', scenarioId: 'scn' } as unknown as AnalysisConfig;
    const { analysis_state } = buildAnalysisStateSave([card], [], 0);
    for (const key of ['zoneRuns', 'zonesDecision', 'sharedBeds']) expect(key in analysis_state.configs[0]).toBe(false);
    const restored = restoreAnalysisState(analysis_state).analysisConfigs[0];
    for (const key of ['zoneRuns', 'zonesDecision', 'sharedBeds']) expect(key in restored).toBe(false);
  });

  it('keeps "One scene for all" so the zones step does not ask again', () => {
    const card = { type: 'scenario', display_name: 'Dinner', zonesDecision: 'single' } as unknown as AnalysisConfig;
    const restored = restoreAnalysisState(buildAnalysisStateSave([card], [], 0).analysis_state).analysisConfigs[0];
    expect(restored.type === 'scenario' && restored.zonesDecision).toBe('single');
  });
});
