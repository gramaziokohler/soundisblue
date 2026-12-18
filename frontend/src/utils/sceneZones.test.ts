import { describe, expect, it } from 'vitest';
import type { AnalysisZone, FoleySoundEvent, SceneZoneRun, ScenarioConfig } from '@/types/analysis';
import type { ScenaristScopePayload } from '@/types/sceneGroup';
import { crowdLevelDbA } from '@/utils/crowdBed';
import {
  allZoneScenariosReady,
  emptyZoneRun,
  hasUnfinishedZones,
  sceneCardCollapsedInfo,
  sceneCardSteps,
  sceneReorchestrateIds,
  sceneScenarioIds,
  sceneScenarioNarrative,
  scenarioIdForGroup,
  sharedBedsDone,
  withZoneRunPatched,
  zoneDecisionPatch,
  zoneScenaristScope,
  zonedCrowdBeds,
} from './sceneZones';

const outline = (x: number) => ({ polygon: [[x, 0], [x + 4, 0], [x + 4, 4], [x, 4]] as [number, number][], z_min: 0, z_max: 3 });
const zone = (id: string, title: string, share: number, x: number): AnalysisZone => ({
  id, title, typology: title, object_ids: [`${id}-obj`], people_share: share, outline: outline(x),
});
const proposals = [zone('zone_1', 'Kitchen', 0.2, 0), zone('zone_2', 'Dining', 0.6, 5), zone('zone_3', 'Bar', 0.2, 10)];

const run = (groupId: string, patch: Partial<SceneZoneRun> = {}): SceneZoneRun => ({ ...emptyZoneRun(groupId, groupId), ...patch });

describe('zoneDecisionPatch', () => {
  it('"One scene for all" only records the decision', () => {
    expect(zoneDecisionPatch({}, proposals, 'single')).toEqual({ zonesDecision: 'single' });
  });

  it('makes one zone group per kept zone, people renormalised over the kept zones, with empty slots', () => {
    const patch = zoneDecisionPatch({}, proposals, { kept: [{ zoneId: 'zone_2', title: 'Dining room' }, { zoneId: 'zone_1', title: '' }] });
    expect(patch.zonesDecision).toBe('zones');
    // Analysis order, the title the user wrote (else the zone's own).
    expect(patch.sceneGroups?.map((g) => [g.id, g.name, g.kind])).toEqual([['zone_1', 'Kitchen', 'zone'], ['zone_2', 'Dining room', 'zone']]);
    const shares = patch.sceneGroups?.map((g) => g.zone?.peopleShare ?? 0) ?? [];
    expect(shares[0]).toBeCloseTo(0.25);
    expect(shares[1]).toBeCloseTo(0.75);
    expect(patch.sceneGroups?.[0].zone?.area).toEqual(outline(0));
    expect(patch.sceneGroups?.[0].zone?.objectIds).toEqual(['zone_1-obj']);
    expect(patch.zoneRuns).toEqual([emptyZoneRun('zone_1', 'zone_1'), emptyZoneRun('zone_2', 'zone_2')]);
  });

  it('keeps the groups a scene already has', () => {
    const custom = { id: 'c1', name: 'Mine', kind: 'custom' as const };
    const patch = zoneDecisionPatch({ sceneGroups: [custom] }, proposals, { kept: [{ zoneId: 'zone_1', title: 'K' }, { zoneId: 'zone_3', title: 'B' }] });
    expect(patch.sceneGroups?.map((g) => g.id)).toEqual(['c1', 'zone_1', 'zone_3']);
  });

  it('one kept zone scopes a single scene to its outline; none kept is a single scene', () => {
    expect(zoneDecisionPatch({}, proposals, { kept: [{ zoneId: 'zone_3', title: 'Bar' }] })).toEqual({
      zonesDecision: 'single',
      sceneScope: { objectIds: [], area: outline(10) },
    });
    expect(zoneDecisionPatch({}, proposals, { kept: [] })).toEqual({ zonesDecision: 'single' });
  });
});

describe('zone slots', () => {
  it('patches one slot and leaves the others as they are', () => {
    const runs = [run('a'), run('b', { scenarioId: 'scn-b' })];
    const next = withZoneRunPatched(runs, 'a', { scenarioId: 'scn-a' });
    expect(next[0].scenarioId).toBe('scn-a');
    expect(next[1]).toBe(runs[1]);
    expect(withZoneRunPatched(runs, 'missing', { scenarioId: 'x' })).toEqual(runs);
  });

  it('is ready for foley only when every slot has its scenario', () => {
    expect(allZoneScenariosReady({ zoneRuns: [run('a', { scenarioId: 's' }), run('b')] })).toBe(false);
    expect(allZoneScenariosReady({ zoneRuns: [run('a', { scenarioId: 's' }), run('b', { scenarioId: 't' })] })).toBe(true);
    expect(allZoneScenariosReady({ zoneRuns: [] })).toBe(false);
  });

  it('lists the scenario ids of a zoned scene', () => {
    const sc = {
      scenarioId: null,
      zoneRuns: [
        run('a', { scenarioId: 'scn-a', foleyResult: { scenarios: [], foleyId: 'fol-a' } }),
        run('b', { scenarioId: 'scn-b' }),
      ],
    };
    expect(sceneScenarioIds(sc)).toEqual(['scn-a', 'scn-b']);
    expect(sceneScenarioIds({ scenarioId: 'one' })).toEqual(['one']);
  });
});

describe('zoneScenaristScope', () => {
  const card = zoneDecisionPatch({}, proposals, {
    kept: [{ zoneId: 'zone_1', title: 'Kitchen' }, { zoneId: 'zone_2', title: 'Dining' }, { zoneId: 'zone_3', title: 'Bar' }],
  });

  it('scopes the scenarist to the zone outline and names the other zones; zone objects are not focus', () => {
    const scope = zoneScenaristScope(card, undefined, 'zone_2');
    expect(scope).toEqual({
      focus_ids: [],
      area: outline(5),
      viewpoint: null,
      zone: { title: 'Dining', index: 1, count: 3, people_share: 0.6, other_titles: ['Kitchen', 'Bar'] },
    });
  });

  it('keeps the card viewpoint', () => {
    const viewpoint = { listener_name: 'L', position: [0, 0, 1.6], forward: [1, 0, 0], focal_length_mm: 35 } as ScenaristScopePayload['viewpoint'];
    const base: ScenaristScopePayload = { focus_ids: [], area: null, viewpoint, zone: null };
    expect(zoneScenaristScope(card, base, 'zone_1')?.viewpoint).toBe(viewpoint);
  });
});

describe('zonedCrowdBeds', () => {
  const scenario = (peopleCount: number) => ({ scenarios: [{ title: 'T', duration: '00:30', peopleCount, likeliness: 9, hasSpeech: true, events: [] }], scenarioId: '' });
  const speech = (character: string) => ({ speeches: [{ id: character, timestamps: [], character, script: 'Hi', position: [0, 0, 1.6] }], speechId: '' });
  const foley = (events: FoleySoundEvent[]) => ({ scenarios: [{ scenario_title: 'T', sound_events: events }], foleyId: '' });

  it('adds one crowd bed for the whole scene from the people of every zone', () => {
    const sc = {
      liveliness: 'lively',
      zoneRuns: [
        run('a', { scenarioResult: scenario(6), speechResult: speech('Anna'), foleyResult: foley([]) }),
        run('b', { scenarioResult: scenario(6), speechResult: speech('Ben'), foleyResult: foley([]) }),
      ],
      sharedBeds: { beds: [], done: true },
    } as Partial<ScenarioConfig> as ScenarioConfig;
    const beds = zonedCrowdBeds(sc);
    expect(beds.length).toBeGreaterThan(0);
    expect(beds.every((b) => b.category === 'background sound')).toBe(true);
    // Idempotent: a scene whose shared beds hold them gets no second set.
    expect(zonedCrowdBeds({ ...sc, sharedBeds: { beds, done: true } })).toEqual([]);
  });

  it('counts the silent people zone by zone, not by speaker name across zones', () => {
    const zone = () => run('x', { scenarioResult: scenario(4), speechResult: speech('Elena'), foleyResult: foley([]) });
    const sc = {
      liveliness: 'lively',
      zoneRuns: [{ ...zone(), groupId: 'a' }, { ...zone(), groupId: 'b' }],
    } as Partial<ScenarioConfig> as ScenarioConfig;
    const beds = zonedCrowdBeds(sc);
    // 3 silent people per zone (4 people, one Elena each): 6 in all, not 8 − 1 = 7 deduped by name.
    const total = 10 * Math.log10(beds.reduce((sum, b) => sum + 10 ** ((b.levelDbA ?? 0) / 10), 0));
    expect(Math.abs(total - crowdLevelDbA(6))).toBeLessThan(0.2);
    expect(Math.abs(total - crowdLevelDbA(7))).toBeGreaterThan(0.4);
  });

  it('adds none when speech is off', () => {
    const sc = {
      includeSpeech: false,
      zoneRuns: [run('a', { scenarioResult: scenario(12), foleyResult: foley([]) })],
    } as Partial<ScenarioConfig> as ScenarioConfig;
    expect(zonedCrowdBeds(sc)).toEqual([]);
  });
});

describe('zone-aware readers of a scene card', () => {
  const groups = [
    { id: 'a', name: 'Kitchen', kind: 'zone' as const },
    { id: 'b', name: 'Dining', kind: 'zone' as const },
  ];
  const events = (...descriptions: string[]) => ({
    scenarios: [{ title: 'T', duration: '00:30', peopleCount: 2, likeliness: 9, events: descriptions.map((d, i) => ({ timestamp: `00:0${i}`, description: d })) }],
    scenarioId: '',
  });
  const foley = (n: number) => ({
    scenarios: [{ scenario_title: 'T', sound_events: Array.from({ length: n }, (_, i) => ({ id: `e${i}` }) as FoleySoundEvent) }],
    foleyId: 'f',
  });
  const zoned = (runs: SceneZoneRun[], patch: Partial<ScenarioConfig> = {}) =>
    ({ scenarioId: null, scenarioResult: null, foleyResult: null, speechResult: null, includeSpeech: false, sceneGroups: groups, zoneRuns: runs, ...patch }) as Partial<ScenarioConfig> as ScenarioConfig;
  const single = (patch: Partial<ScenarioConfig> = {}) =>
    ({ scenarioId: null, scenarioResult: null, foleyResult: null, speechResult: null, includeSpeech: false, ...patch }) as Partial<ScenarioConfig> as ScenarioConfig;

  it('re-orchestrates every zone scenario of a split scene, the shown scenario of a single one', () => {
    const sc = zoned([run('a', { scenarioId: 'scn-a' }), run('b', { scenarioId: 'scn-b' })]);
    expect(sceneReorchestrateIds(sc, 'scn-a')).toEqual(['scn-a', 'scn-b']);
    expect(sceneReorchestrateIds(single({ scenarioId: 'one' }), 'one')).toEqual(['one']);
    expect(sceneReorchestrateIds(undefined, 'x')).toEqual(['x']);
    expect(sceneReorchestrateIds(undefined, undefined)).toBeUndefined();
  });

  it('gives a card the scenario of its zone; a Shared card of a split scene has none', () => {
    const sc = zoned([run('a', { scenarioId: 'scn-a' }), run('b', { scenarioId: 'scn-b' })]);
    expect(scenarioIdForGroup(sc, 'b')).toBe('scn-b');
    expect(scenarioIdForGroup(sc, undefined)).toBeNull();
    expect(scenarioIdForGroup(sc, 'gone')).toBeNull();
    expect(scenarioIdForGroup(single({ scenarioId: 'one' }), undefined)).toBe('one');
    expect(scenarioIdForGroup(single(), 'a')).toBeNull();
  });

  it('writes the scenario narrative of every zone, labelled by its zone title', () => {
    const sc = zoned([run('a', { scenarioResult: events('Kettle boils') }), run('b', { scenarioResult: events('Plates', 'Chairs') })]);
    expect(sceneScenarioNarrative(sc)).toBe('Kitchen:\n00:00 Kettle boils\nDining:\n00:00 Plates\n00:01 Chairs');
    expect(sceneScenarioNarrative(single({ scenarioResult: events('Door') }))).toBe('00:00 Door');
    expect(sceneScenarioNarrative(single())).toBe('');
  });

  it('counts the shared beds as done only once the shared-beds agent answered', () => {
    expect(sharedBedsDone({ sharedBeds: { beds: [], done: true } })).toBe(true);
    // The crowd bed alone does not make the agent's beds done.
    expect(sharedBedsDone({ sharedBeds: { beds: [{ id: 'crowd_murmur_1' } as FoleySoundEvent], done: false } })).toBe(false);
    expect(sharedBedsDone({ sharedBeds: null })).toBe(false);
    expect(sharedBedsDone({})).toBe(false);
  });

  it('a split scene with a zone still missing its scenario or foley is unfinished', () => {
    const doneRun = run('a', { scenarioId: 'scn-a', foleyResult: foley(2) });
    expect(hasUnfinishedZones(zoned([doneRun, run('b')]))).toBe(true);
    expect(hasUnfinishedZones(zoned([doneRun, run('b', { scenarioId: 'scn-b' })]))).toBe(true);
    expect(hasUnfinishedZones(zoned([doneRun, run('b', { scenarioId: 'scn-b', foleyResult: foley(0) })]))).toBe(false);
    expect(hasUnfinishedZones(single())).toBe(false);
  });

  it('the expert card reads a split scene from its zones', () => {
    const half = zoned([run('a', { scenarioId: 'scn-a', foleyResult: foley(2) }), run('b')]);
    expect(sceneCardSteps(half)).toEqual({ scenarioDone: false, foleyDone: false, foleyCount: 2 });
    const scenarios = zoned([run('a', { scenarioId: 'scn-a' }), run('b', { scenarioId: 'scn-b' })]);
    expect(sceneCardSteps(scenarios)).toEqual({ scenarioDone: true, foleyDone: false, foleyCount: 0 });
    expect(sceneCardCollapsedInfo(scenarios)).toBe('(2 zone scenarios)');
    const finished = zoned([run('a', { scenarioId: 'scn-a', foleyResult: foley(2) }), run('b', { scenarioId: 'scn-b', foleyResult: foley(1) })]);
    expect(sceneCardSteps(finished)).toEqual({ scenarioDone: true, foleyDone: true, foleyCount: 3 });
    expect(sceneCardCollapsedInfo(finished)).toBe('(3 foley sounds · 2 zones)');
  });

  it('the expert card reads a single scene from its own fields', () => {
    expect(sceneCardSteps(single())).toEqual({ scenarioDone: false, foleyDone: false, foleyCount: 0 });
    expect(sceneCardCollapsedInfo(single())).toBe('');
    const scenario = single({ scenarioResult: events('Door'), scenarioId: 's' });
    expect(sceneCardSteps(scenario)).toEqual({ scenarioDone: true, foleyDone: false, foleyCount: 0 });
    expect(sceneCardCollapsedInfo(scenario)).toBe('(scenario generated)');
    const withFoley = single({ scenarioResult: events('Door'), scenarioId: 's', foleyResult: foley(1) });
    expect(sceneCardSteps(withFoley)).toEqual({ scenarioDone: true, foleyDone: true, foleyCount: 1 });
    expect(sceneCardCollapsedInfo(withFoley)).toBe('(1 foley sound)');
  });
});
