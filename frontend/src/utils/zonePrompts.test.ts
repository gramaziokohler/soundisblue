import { describe, expect, it } from 'vitest';
import type { FoleySoundEvent, SceneZoneRun, ScenarioConfig } from '@/types/analysis';
import { scenarioSourcePrompts, sharedBedPrompts, zonedScenePrompts } from './zonePrompts';

const foleyEvent = (id: string, soundName: string, extra: Partial<FoleySoundEvent> = {}): FoleySoundEvent => ({
  id,
  soundName,
  description: `${soundName} sound`,
  duration: '00:04',
  timestamps: ['00:10'],
  category: 'sound_event',
  objectsInvolved: [],
  position: [1, 2, 3],
  spl: '-30 dBFS',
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
  spl: '-44 dBFS',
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
    sharedBeds: { beds: [bed] },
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
  });

  it('adds the shared beds once, in the Shared group (no group id, no scenario source)', () => {
    const beds = zonedScenePrompts(sc).filter((p) => !p.metadata?.scenarioSource);
    expect(beds).toHaveLength(1);
    expect(beds[0].metadata?.sceneGroupId).toBeUndefined();
    expect(beds[0].metadata?.category).toBe('background sound');
    expect(beds[0].metadata?.dbfs).toBe(-44);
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
    expect(p.metadata).toMatchObject({ dbfs: -44, category: 'background sound', spatial: false, duration_seconds: 30 });
  });
});
