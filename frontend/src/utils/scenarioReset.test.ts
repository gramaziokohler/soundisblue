import { describe, expect, it } from 'vitest';
import type { FoleyResult, ScenarioConfig, ScenarioResult, SpeechResult } from '@/types/analysis';
import type { SceneGroup } from '@/types/sceneGroup';
import { emptyZoneRun } from './sceneZones';
import { scenarioResetPatch } from './scenarioReset';

const scenarioResult = { scenarios: [] } as unknown as ScenarioResult;
const foley = { scenarios: [], foleyId: 'f' } as unknown as FoleyResult;
const speech = { speeches: [], speechId: 's' } as unknown as SpeechResult;
const orchestrate = { entries: [] } as unknown as NonNullable<ScenarioConfig['orchestrateResult']>;

type ResetCard = Parameters<typeof scenarioResetPatch>[0];

const card = (patch: Partial<ScenarioConfig> = {}): ResetCard => ({
  scenarioResult,
  scenarioId: 'sc-1',
  foleyResult: null,
  speechResult: null,
  orchestrateResult: null,
  ...patch,
});

const zoneGroup = (id: string): SceneGroup => ({
  id,
  name: id,
  kind: 'zone',
  zone: { area: { polygon: [[0, 0], [1, 0], [1, 1]], z_min: 0, z_max: 3 }, objectIds: [], peopleShare: 0.5 },
});

describe('scenarioResetPatch', () => {
  it('clears the orchestration first', () => {
    expect(scenarioResetPatch(card({ foleyResult: foley, speechResult: speech, orchestrateResult: orchestrate }))).toEqual({
      orchestrateResult: null,
      orchestrateId: null,
    });
  });

  it('then foley and speech, then foley alone (single scene)', () => {
    expect(scenarioResetPatch(card({ foleyResult: foley, speechResult: speech }))).toEqual({
      foleyResult: null,
      speechResult: null,
      speechId: null,
      selectedFoleyKeys: [],
    });
    expect(scenarioResetPatch(card({ foleyResult: foley }))).toEqual({ foleyResult: null, selectedFoleyKeys: [] });
  });

  it('a split scene clears every zone foley and speech, keeping the zone scenarios', () => {
    const zoneRuns = [
      { ...emptyZoneRun('zone_1', 'zone_1'), scenarioId: 'z1', foleyResult: foley, selectedFoleyKeys: ['a'], speechResult: speech, speechId: 'sp' },
      { ...emptyZoneRun('zone_2', 'zone_2'), scenarioId: 'z2' },
    ];
    const patch = scenarioResetPatch(card({ scenarioId: null, scenarioResult: null, zoneRuns, zonesDecision: 'zones' }));
    expect(patch.zoneRuns).toEqual([
      { ...emptyZoneRun('zone_1', 'zone_1'), scenarioId: 'z1' },
      { ...emptyZoneRun('zone_2', 'zone_2'), scenarioId: 'z2' },
    ]);
    expect(patch).not.toHaveProperty('zonesDecision');
  });

  it('the last step clears the scenario, the zone slots, the zones answer, the shared beds and the zone groups', () => {
    const custom: SceneGroup = { id: 'custom-1', name: 'Group 1', kind: 'custom' };
    const patch = scenarioResetPatch(card({
      scenarioId: null,
      scenarioResult: null,
      zoneRuns: [{ ...emptyZoneRun('zone_1', 'zone_1'), scenarioId: 'z1' }],
      zonesDecision: 'zones',
      sharedBeds: { beds: [], done: true },
      sceneGroups: [zoneGroup('zone_1'), custom],
    }));
    expect(patch).toMatchObject({
      scenarioRawText: '',
      scenarioResult: null,
      scenarioId: null,
      zoneRuns: undefined,
      zonesDecision: undefined,
      sharedBeds: undefined,
      sceneGroups: [custom],
    });
    expect(patch).toHaveProperty('zonesDecision');
  });

  it('a single scene that answered "one scene for all" forgets that answer on the last step', () => {
    const patch = scenarioResetPatch(card({ zonesDecision: 'single' }));
    expect(patch).toHaveProperty('zonesDecision', undefined);
    expect(patch).not.toHaveProperty('sceneGroups');
  });
});
