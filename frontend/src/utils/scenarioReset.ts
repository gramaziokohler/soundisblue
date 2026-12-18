/**
 * The step-by-step reset of a scenario card (expert card header Reset, `analysisStore.handleReset`): each call clears
 * the latest step only — orchestration, then foley + speech, then foley, then the whole scenario. A scene split into
 * zones clears its zones' foley + speech together, and its last step also forgets the zones answer, the zone slots,
 * the shared beds and the zone groups, so the next run asks for the zones again (the sound cards of those groups
 * stay, like every reset leaves the sound cards, and fall back to the Shared group).
 */

import type { ScenarioConfig } from '@/types/analysis';
import { isZonedScenario } from '@/utils/sceneZones';

type ResetCard = Pick<
  ScenarioConfig,
  'scenarioResult' | 'scenarioId' | 'foleyResult' | 'speechResult' | 'orchestrateResult'
> & Partial<Pick<ScenarioConfig, 'zoneRuns' | 'zonesDecision' | 'sharedBeds' | 'sceneGroups'>>;

export function scenarioResetPatch(sc: ResetCard): Partial<ScenarioConfig> {
  if (sc.orchestrateResult) return { orchestrateResult: null, orchestrateId: null };

  const zoneRuns = sc.zoneRuns ?? [];
  if (isZonedScenario(sc) && zoneRuns.some((r) => r.foleyResult || r.speechResult)) {
    return {
      zoneRuns: zoneRuns.map((r) => ({ ...r, foleyResult: null, selectedFoleyKeys: [], speechResult: null, speechId: null })),
    };
  }
  if (sc.foleyResult && sc.speechResult) {
    return { foleyResult: null, speechResult: null, speechId: null, selectedFoleyKeys: [] };
  }
  if (sc.foleyResult) return { foleyResult: null, selectedFoleyKeys: [] };

  const hasZoneGroups = (sc.sceneGroups ?? []).some((g) => g.kind === 'zone');
  return {
    scenarioRawText: '',
    scenarioResult: null,
    scenarioId: null,
    foleyResult: null,
    speechResult: null,
    speechId: null,
    orchestrateResult: null,
    orchestrateId: null,
    selectedFoleyKeys: [],
    zoneRuns: undefined,
    zonesDecision: undefined,
    sharedBeds: undefined,
    ...(hasZoneGroups ? { sceneGroups: (sc.sceneGroups ?? []).filter((g) => g.kind !== 'zone') } : {}),
  };
}
