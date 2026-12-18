import { describe, it, expect } from 'vitest';
import { buildCrowdBeds, crowdLevelDbA, isCrowdBedCard, silentPeopleCount, withCrowdBed } from './crowdBed';
import type { FoleyResult, ScenarioItem, SpeechResult } from '@/types/analysis';
import { CROWD_BED, LEVEL_DBA } from '@/utils/constants';

const scenario = (peopleCount: number, hasSpeech = true): ScenarioItem => ({
  title: 'Café', duration: '0:30', peopleCount, hasSpeech, likeliness: 9, events: [],
});

const speech = (...names: string[]): SpeechResult => ({
  speechId: 's',
  speeches: names.map((n, i) => ({ id: `${n}_1`, character: n, script: 'Hi', timestamps: ['00:01'], position: [i, 0, 1.25] })),
});

const foley = (beds: string[] = []): FoleyResult => ({
  foleyId: 'f',
  scenarios: [{
    scenario_title: 'Café',
    sound_events: beds.map((name, i) => ({
      id: `bed_${i}`, soundName: name, description: name, duration: '00:30', timestamps: ['00:00'],
      category: 'background sound', objectsInvolved: [], position: [0, 0, 1.5], levelDbA: 40,
    })),
  }],
});

const FIRST_ID = `${CROWD_BED.ENTRY_ID_PREFIX}1`;
const energySum = (levels: number[]) => 10 * Math.log10(levels.reduce((sum, l) => sum + 10 ** (l / 10), 0));

describe('crowd murmur bed', () => {
  it('counts the people without a speaking part', () => {
    expect(silentPeopleCount(scenario(8), speech('Felix', 'Chloe', 'Alex', 'Lucas'))).toBe(4);
    expect(silentPeopleCount(scenario(2), speech('Felix', 'Chloe', 'Alex'))).toBe(0);
  });

  it('adds a bed when enough people are silent for the atmosphere', () => {
    const input = { scenario: scenario(8), foley: foley(['cafe room tone']), speech: speech('Felix', 'Chloe', 'Alex', 'Lucas') };
    expect(buildCrowdBeds({ ...input, liveliness: 'calm' })[0]?.id).toBe(FIRST_ID); // 4 silent ≥ 4
    expect(buildCrowdBeds({ ...input, scenario: scenario(6), liveliness: 'calm' })).toEqual([]); // 2 silent < 4
    expect(buildCrowdBeds({ ...input, scenario: scenario(6), liveliness: 'lively' })).not.toEqual([]); // 2 ≥ 2
  });

  it('describes a large crowd as a busy room', () => {
    const [bed] = buildCrowdBeds({ scenario: scenario(30), foley: foley(), speech: speech('A') });
    expect(bed?.description).toBe(CROWD_BED.LARGE_DESCRIPTION);
    expect(bed?.category).toBe('background sound');
  });

  it('adds nothing without speech or when a murmur bed already exists', () => {
    const base = { scenario: scenario(10), foley: foley(), speech: speech('A') };
    expect(buildCrowdBeds({ ...base, scenario: scenario(10, false) })).toEqual([]);
    expect(buildCrowdBeds({ ...base, includeSpeech: false })).toEqual([]);
    expect(buildCrowdBeds({ ...base, foley: foley(['distant chatter']) })).toEqual([]);
  });

  it('generates the voices from the agent prompt, never a catalogue recording', () => {
    const prompted = { ...foley(), crowd: { prompt: 'hushed voices in a library' } };
    const [bed] = buildCrowdBeds({ scenario: scenario(10), foley: prompted, speech: speech('A') });
    expect(bed?.description).toBe('hushed voices in a library');
    expect(bed?.soundName).toBe(CROWD_BED.SOUND_NAME);
    expect(bed && 'catalogSound' in bed).toBe(false);
  });

  it('uses the generic prompt when the agent gave no crowd choice', () => {
    const [bed] = buildCrowdBeds({ scenario: scenario(5), speech: speech('A'), foley: { ...foley(), crowd: null } });
    expect(bed?.description).toBe(CROWD_BED.SMALL_DESCRIPTION);
  });

  it('appends the bed to the first foley scenario with its selection key', () => {
    const added = withCrowdBed({ scenario: scenario(10), foley: foley(['room tone']), speech: speech('A') });
    expect(added?.key).toBe(`Café__${CROWD_BED.SOUND_NAME}`);
    expect(added?.foley.scenarios[0].sound_events.map((s) => s.id)).toEqual(['bed_0', FIRST_ID]);
  });
});

describe('crowd level and points', () => {
  it('is one talker at normal effort plus 10·log10(N) for N silent people, dB(A) at 1 m', () => {
    expect(crowdLevelDbA(1)).toBeCloseTo(CROWD_BED.PERSON_LEVEL_DBA);
    expect(crowdLevelDbA(10)).toBeCloseTo(CROWD_BED.PERSON_LEVEL_DBA + 10);
    expect(crowdLevelDbA(10_000)).toBe(LEVEL_DBA.CLAMP.background[1]);
  });

  it('splits the crowd over up to 3 positioned points spread over the speakers', () => {
    const speakers = speech('A', 'B', 'C', 'D', 'E'); // positions x = 0..4
    const beds = buildCrowdBeds({ scenario: scenario(13), foley: foley(), speech: speakers }); // 8 silent
    expect(beds).toHaveLength(CROWD_BED.MAX_POINTS);
    expect(new Set(beds.map((b) => b.id)).size).toBe(beds.length);
    // Distinct prompts: identical ones would generate one identical (correlated) clip at every point.
    expect(new Set(beds.map((b) => b.description)).size).toBe(beds.length);
    // Each point is −10·log10(points): together they give the crowd level.
    for (const bed of beds) expect(bed.levelDbA).toBeCloseTo(crowdLevelDbA(8) - 10 * Math.log10(beds.length), 1);
    expect(energySum(beds.map((b) => b.levelDbA ?? 0))).toBeCloseTo(crowdLevelDbA(8), 1);
    // Spread: the two ends of the row of speakers are both used; every point is a speaker's place.
    const xs = beds.map((b) => b.position[0]).sort((a, b) => a - b);
    expect(xs[0]).toBe(0);
    expect(xs[xs.length - 1]).toBe(4);
    const speakerPlaces = speakers.speeches.map((s) => JSON.stringify(s.position));
    for (const bed of beds) {
      expect(speakerPlaces).toContain(JSON.stringify(bed.position));
      expect(bed.spatial).toBe(true);
    }
  });

  it('uses no more points than speaker places or silent people', () => {
    expect(buildCrowdBeds({ scenario: scenario(11), foley: foley(), speech: speech('A') })).toHaveLength(1);
    const twoSilent = buildCrowdBeds({ scenario: scenario(7), foley: foley(), speech: speech('A', 'B', 'C', 'D', 'E'), liveliness: 'lively' });
    expect(twoSilent).toHaveLength(2);
  });
});

describe('silent people override', () => {
  it('uses the given silent count for the level and the points instead of counting speakers by name', () => {
    const speakers = speech('A', 'B', 'C', 'D', 'E');
    const [bed] = buildCrowdBeds({ scenario: scenario(7), foley: foley(), speech: speakers, silentPeople: 1, liveliness: 'lively' });
    expect(bed).toBeUndefined(); // 1 silent person: below what the atmosphere needs
    const beds = buildCrowdBeds({ scenario: scenario(7), foley: foley(), speech: speakers, silentPeople: 9 });
    expect(beds).toHaveLength(CROWD_BED.MAX_POINTS);
    expect(energySum(beds.map((b) => b.levelDbA ?? 0))).toBeCloseTo(crowdLevelDbA(9), 1);
  });
});

describe('isCrowdBedCard', () => {
  it('recognises the crowd murmur background card only', () => {
    expect(isCrowdBedCard({ display_name: CROWD_BED.SOUND_NAME, category: 'background' })).toBe(true);
    expect(isCrowdBedCard({ display_name: CROWD_BED.SOUND_NAME, category: 'background sound' })).toBe(true);
    expect(isCrowdBedCard({ display_name: 'Crowd Murmur', category: 'background' })).toBe(true);
    expect(isCrowdBedCard({ display_name: 'Room tone', category: 'background' })).toBe(false);
    expect(isCrowdBedCard({ display_name: CROWD_BED.SOUND_NAME, category: 'speech' })).toBe(false);
    expect(isCrowdBedCard({ category: 'background' })).toBe(false);
  });
});
