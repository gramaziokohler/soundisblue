import { describe, expect, it } from 'vitest';
import type { FoleySoundEvent, SceneZoneRun, ScenarioConfig } from '@/types/analysis';
import { missingZonedPromptScope, scenarioSourcePrompts, sharedBedPrompts, zonedScenePrompts } from './zonePrompts';
import { defaultLevelDbA } from '@/lib/audio/utils/calibrated-level';
import { LEVEL_DBA } from '@/utils/constants';

const foleyEvent = (id: string, soundName: string, extra: Partial<FoleySoundEvent> = {}): FoleySoundEvent => ({
  id,
  soundName,
  description: `${soundName} sound`,
  duration: '00:04',
  timestamps: ['00:10'],
  category: 'sound_event',
  objectsInvolved: [],
  position: [1, 2, 3],
  levelDbA: 58,
  copyCount: 2,
  ...extra,
});

const zoneRun = (groupId: string, scenarioId: string, foleyId: string): SceneZoneRun => ({
  groupId,
  zoneId: groupId,
  scenarioResult: null,
  scenarioId,
  foleyResult: { scenarios: [{ scenario_title: 'Morning', sound_events: [foleyEvent('e1', 'Cups')] }], foleyId },
  selectedFoleyKeys: ['Morning__Cups'],
  speechResult: { speeches: [{ id: 's1', timestamps: ['00:05'], character: 'Clara', script: 'Hello; Bye', position: [0, 0, 1.6] }], speechId: `${foleyId}-speech` },
  speechId: `${foleyId}-speech`,
});

const bed: FoleySoundEvent = {
  ...foleyEvent('bed_1', 'Room tone'),
  category: 'background sound',
  timestamps: ['00:00'],
  duration: '00:30',
  levelDbA: 42,
  copyCount: 1,
  spatial: false,
  position: [5, 5, 1.5],
};

describe('scenarioSourcePrompts', () => {
  it('keeps the single-scene cards as they were (ids, selection, speech lines, no group)', () => {
    const prompts = scenarioSourcePrompts({
      scenarioId: 'scn',
      foleyResult: {
        scenarios: [{ scenario_title: 'Morning', sound_events: [foleyEvent('e1', 'Cups'), foleyEvent('e2', 'Door')] }],
        foleyId: 'fol',
      },
      selectedFoleyKeys: ['Morning__Cups'],
      speechResult: { speeches: [{ id: 's1', timestamps: [], character: 'Clara', script: 'Hello; Bye', position: [0, 0, 1.6] }], speechId: 'sp' },
    });
    expect(prompts.map((p) => p.id)).toEqual(['foley-fol-0-0', 'speech-sp-0']);
    const [foley, speech] = prompts;
    expect(foley.metadata?.scenarioSource).toMatchObject({ scenarioId: 'scn', foleyId: 'fol', speechId: 'sp', entryId: 'e1', copyCount: 2 });
    expect(foley.metadata?.duration_seconds).toBe(4);
    expect(foley.position).toEqual([1, 2, 3]);
    expect(speech.metadata?.scenarioSource).toMatchObject({ isSpeech: true, speechLines: ['Hello', 'Bye'], copyCount: 2 });
    expect(prompts.every((p) => p.metadata?.sceneGroupId === undefined)).toBe(true);
  });
});

describe('zonedScenePrompts', () => {
  const sc = {
    zoneRuns: [zoneRun('zone_1', 'scn-a', 'fol-a'), zoneRun('zone_2', 'scn-b', 'fol-a')],
    sharedBeds: { beds: [bed], done: true },
  } as Pick<ScenarioConfig, 'zoneRuns' | 'sharedBeds'>;

  it('gives two zones with the same entry ids distinct cards, each in its zone group', () => {
    const prompts = zonedScenePrompts(sc).filter((p) => p.metadata?.scenarioSource);
    expect(prompts).toHaveLength(4);
    expect(new Set(prompts.map((p) => p.id)).size).toBe(4);
    const cups = prompts.filter((p) => p.displayName === 'Cups');
    expect(cups.map((p) => p.metadata?.sceneGroupId)).toEqual(['zone_1', 'zone_2']);
    expect(cups.map((p) => p.metadata?.scenarioSource?.scenarioId)).toEqual(['scn-a', 'scn-b']);
    const speech = prompts.filter((p) => p.metadata?.scenarioSource?.isSpeech);
    expect(speech.map((p) => p.metadata?.sceneGroupId)).toEqual(['zone_1', 'zone_2']);
    // Levels are dB(A) at 1 m: a foley card starts at the agent's level, speech at its category default.
    expect(cups.map((p) => p.metadata?.level_dba)).toEqual([58, 58]);
    expect(speech.map((p) => p.metadata?.level_dba)).toEqual([defaultLevelDbA('speech'), defaultLevelDbA('speech')]);
    expect(prompts.every((p) => !('dbfs' in (p.metadata ?? {})))).toBe(true);
  });

  it('adds the shared beds once, in the Shared group (no group id, no scenario source)', () => {
    const beds = zonedScenePrompts(sc).filter((p) => !p.metadata?.scenarioSource);
    expect(beds).toHaveLength(1);
    expect(beds[0].metadata?.sceneGroupId).toBeUndefined();
    expect(beds[0].metadata?.category).toBe('background');
    expect(beds[0].metadata?.level_dba).toBe(42);
    expect(beds[0].metadata).not.toHaveProperty('dbfs');
  });

  it('skips a zone whose agents produced nothing', () => {
    const empty = { ...zoneRun('zone_3', 'scn-c', 'fol-c'), foleyResult: null, speechResult: null, selectedFoleyKeys: [] };
    const prompts = zonedScenePrompts({ zoneRuns: [empty], sharedBeds: null });
    expect(prompts).toEqual([]);
  });
});

describe('sharedBedPrompts', () => {
  it('makes one global background card per bed at its level', () => {
    const [p] = sharedBedPrompts([bed]);
    expect(p).toMatchObject({ text: 'Room tone sound', displayName: 'Room tone', selected: true, position: [5, 5, 1.5] });
    expect(p.metadata).toMatchObject({ level_dba: 42, category: 'background', spatial: false, duration_seconds: 30 });
  });

  it('keeps a positioned bed (the crowd murmur) positioned, and a bed without a flag positioned', () => {
    const crowd = { ...bed, id: 'crowd_murmur_1', soundName: 'crowd murmur', spatial: true };
    const { spatial: _spatial, ...unflagged } = bed;
    expect(sharedBedPrompts([crowd])[0].metadata?.spatial).toBe(true);
    expect(sharedBedPrompts([unflagged])[0].metadata?.spatial).toBe(true);
    expect(sharedBedPrompts([bed])[0].metadata?.spatial).toBe(false);
  });

  it('reads a bed saved before levels were dB(A) (its spl, dB(A) = dBFS + 98)', () => {
    const { levelDbA: _level, ...legacy } = bed;
    expect(sharedBedPrompts([{ ...legacy, spl: '-44 dBFS' }])[0].metadata?.level_dba).toBe(54);
    expect(sharedBedPrompts([legacy])[0].metadata?.level_dba).toBe(defaultLevelDbA('background'));
  });
});

describe('foley levels', () => {
  const prompt = (sound: FoleySoundEvent) => scenarioSourcePrompts({
    scenarioId: 'scn',
    foleyResult: { scenarios: [{ scenario_title: 'T', sound_events: [sound] }], foleyId: 'f' },
    selectedFoleyKeys: [`T__${sound.soundName}`],
    speechResult: null,
  })[0];

  it('starts a card at the level the agent gave, clamped to its category band', () => {
    expect(prompt(foleyEvent('e1', 'Slam', { levelDbA: 86 })).metadata?.level_dba).toBe(86);
    expect(prompt(foleyEvent('e1', 'Slam', { levelDbA: 300 })).metadata?.level_dba).toBe(LEVEL_DBA.CLAMP.sound_event[1]);
  });

  it('gives a foley entry without a level its category default, or reads its legacy spl', () => {
    const { levelDbA: _level, ...legacy } = foleyEvent('e1', 'Cups');
    expect(prompt(legacy).metadata?.level_dba).toBe(defaultLevelDbA('sound_event'));
    expect(prompt({ ...legacy, spl: '-30 dBFS' }).metadata?.level_dba).toBe(68);
  });
});

describe('missing prompts of a split scene', () => {
  const sc = {
    zoneRuns: [zoneRun('zone_1', 'scn-a', 'fol-a'), zoneRun('zone_2', 'scn-b', 'fol-b')],
    sharedBeds: { beds: [bed], done: true },
  } as Pick<ScenarioConfig, 'zoneRuns' | 'sharedBeds'>;
  const bedCard = { prompt: 'Room tone sound', display_name: 'Room tone' };

  it('names the zones with results but no card in their group, and the beds no card holds', () => {
    expect(missingZonedPromptScope(sc, [])).toEqual({ groupIds: ['zone_1', 'zone_2'], bedIds: ['bed_1'] });
    expect(missingZonedPromptScope(sc, [{ prompt: 'Cups', sceneGroupId: 'zone_1' }, bedCard])).toEqual({ groupIds: ['zone_2'], bedIds: [] });
  });

  it('is null once every zone and bed has its cards; a zone that produced nothing is never missing', () => {
    const cards = [{ prompt: 'x', sceneGroupId: 'zone_1' }, { prompt: 'y', sceneGroupId: 'zone_2' }, bedCard];
    expect(missingZonedPromptScope(sc, cards)).toBeNull();
    const empty = { ...zoneRun('zone_3', 'scn-c', 'fol-c'), foleyResult: null, speechResult: null, selectedFoleyKeys: [] };
    expect(missingZonedPromptScope({ ...sc, zoneRuns: [...sc.zoneRuns!, empty] }, cards)).toBeNull();
  });

  it('limits the prompts to the given zones and beds', () => {
    const prompts = zonedScenePrompts(sc, { groupIds: ['zone_2'], bedIds: [] });
    expect(prompts.length).toBeGreaterThan(0);
    expect(prompts.every((p) => p.metadata?.sceneGroupId === 'zone_2')).toBe(true);
    const bedsOnly = zonedScenePrompts(sc, { groupIds: [], bedIds: ['bed_1'] });
    expect(bedsOnly.map((p) => p.displayName)).toEqual(['Room tone']);
  });
});
