/**
 * A scene split into zones (stateless helpers shared by analysisStore, sceneWorkflowStore, the serializer and the
 * scene UI). A split scene card keeps one pipeline slot per zone group (`ScenarioConfig.zoneRuns`) next to its
 * single-scene fields, which stay unused; its Shared group holds the global beds (`sharedBeds`).
 */

import type {
  AnalysisZone,
  FoleyResult,
  ScenarioConfig,
  ScenarioItem,
  SceneZoneRun,
  SharedBed,
  SpeechResult,
} from '@/types/analysis';
import type { SceneGroup, ScenaristScopePayload } from '@/types/sceneGroup';
import { withSceneGroupAdded } from '@/lib/audio/utils/scene-groups';
import { buildCrowdBeds } from '@/utils/crowdBed';
import { isScenarioSpeechDone } from '@/utils/scenarioSpeech';

/** The pipeline result fields a zone slot holds (the same names as on the scene card). */
export type ZoneRunResults = Omit<SceneZoneRun, 'groupId' | 'zoneId'>;

/** The user's answer on the zones step: the zones kept (with the title they show) or one scene for all. */
export type ZonesDecision = { kept: { zoneId: string; title: string }[] } | 'single';

/** A slot with no result yet. */
export function emptyZoneRun(groupId: string, zoneId: string): SceneZoneRun {
  return {
    groupId,
    zoneId,
    scenarioResult: null,
    scenarioId: null,
    foleyResult: null,
    selectedFoleyKeys: [],
    speechResult: null,
    speechId: null,
  };
}

/** True for a scene card split into zones. */
export function isZonedScenario(sc: Pick<ScenarioConfig, 'zoneRuns'> | null | undefined): boolean {
  return (sc?.zoneRuns?.length ?? 0) > 0;
}

export function zoneRunOf(sc: Pick<ScenarioConfig, 'zoneRuns'> | null | undefined, groupId: string): SceneZoneRun | undefined {
  return sc?.zoneRuns?.find((r) => r.groupId === groupId);
}

/** The slots with one patched (the others keep their identity); unchanged when the slot is missing. */
export function withZoneRunPatched(runs: SceneZoneRun[] | undefined, groupId: string, patch: Partial<ZoneRunResults>): SceneZoneRun[] {
  return (runs ?? []).map((r) => (r.groupId === groupId ? { ...r, ...patch } : r));
}

/** The scene card as one zone run sees it: the card with that slot's results in place of its own. */
export function zoneSlotView(sc: ScenarioConfig, run: SceneZoneRun): ScenarioConfig {
  return {
    ...sc,
    scenarioResult: run.scenarioResult,
    scenarioId: run.scenarioId,
    foleyResult: run.foleyResult,
    selectedFoleyKeys: run.selectedFoleyKeys,
    speechResult: run.speechResult,
    speechId: run.speechId,
  };
}

/** Every slot has its scenario (the foley step may start). False for a card with no slot. */
export function allZoneScenariosReady(sc: Pick<ScenarioConfig, 'zoneRuns'>): boolean {
  const runs = sc.zoneRuns ?? [];
  return runs.length > 0 && runs.every((r) => !!r.scenarioId);
}

/** The slot's foley + speech need no (more) work. */
export function isZoneFoleyDone(sc: ScenarioConfig, run: SceneZoneRun): boolean {
  return !!run.foleyResult && isScenarioSpeechDone(zoneSlotView(sc, run));
}

/** Scenario ids a scene's sounds orchestrate under: its own, or one per zone slot. */
export function sceneScenarioIds(sc: Pick<ScenarioConfig, 'scenarioId' | 'zoneRuns'>): string[] {
  if (isZonedScenario(sc)) return (sc.zoneRuns ?? []).flatMap((r) => (r.scenarioId ? [r.scenarioId] : []));
  return sc.scenarioId ? [sc.scenarioId] : [];
}

/**
 * Scenario ids "Re-orchestrate timeline" runs for the scene shown: every zone's of a split scene, else the scenario of
 * the cards shown (`shownScenarioId`); undefined = every scenario.
 */
export function sceneReorchestrateIds(
  sc: Pick<ScenarioConfig, 'scenarioId' | 'zoneRuns'> | undefined,
  shownScenarioId: string | undefined,
): string[] | undefined {
  if (sc && isZonedScenario(sc)) return sceneScenarioIds(sc);
  return shownScenarioId ? [shownScenarioId] : undefined;
}

/**
 * Scenario a sound card of the scene orchestrates under, from its group: its zone's slot on a split scene (a card in
 * the Shared group, or in a group with no slot, has none), the scene's own scenario otherwise.
 */
export function scenarioIdForGroup(
  sc: Pick<ScenarioConfig, 'scenarioId' | 'zoneRuns'>,
  sceneGroupId: string | undefined,
): string | null {
  if (!isZonedScenario(sc)) return sc.scenarioId ?? null;
  return sceneGroupId ? zoneRunOf(sc, sceneGroupId)?.scenarioId ?? null : null;
}

/** The scene's scenario events as text lines ("MM:SS description"); a split scene's per zone, under its zone title. */
export function sceneScenarioNarrative(sc: Pick<ScenarioConfig, 'scenarioResult' | 'zoneRuns' | 'sceneGroups'>): string {
  const lines = (result: ScenarioConfig['scenarioResult']) =>
    (result?.scenarios?.[0]?.events ?? []).map((e) => `${e.timestamp} ${e.description}`);
  if (!isZonedScenario(sc)) return lines(sc.scenarioResult).join('\n');
  const titles = new Map((sc.sceneGroups ?? []).map((g) => [g.id, g.name]));
  return (sc.zoneRuns ?? [])
    .flatMap((r) => {
      const events = lines(r.scenarioResult);
      return events.length > 0 ? [`${titles.get(r.groupId) ?? r.groupId}:`, ...events] : [];
    })
    .join('\n');
}

/** The shared-beds agent answered for this split scene (the crowd bed alone does not count). */
export function sharedBedsDone(sc: Pick<ScenarioConfig, 'sharedBeds'>): boolean {
  return sc.sharedBeds?.done === true;
}

/** A split scene with a zone slot still missing its scenario, foley or speech (its run must not end as done). */
export function hasUnfinishedZones(sc: ScenarioConfig): boolean {
  return isZonedScenario(sc) && (sc.zoneRuns ?? []).some((r) => !isZoneFoleyDone(sc, r));
}

/** What the expert scene card shows of the pipeline: scenario done, foley done, foley sound count. */
export interface SceneCardSteps {
  scenarioDone: boolean;
  foleyDone: boolean;
  foleyCount: number;
}

function foleyCountOf(foley: FoleyResult | null): number {
  return foley?.scenarios.reduce((n, s) => n + s.sound_events.length, 0) ?? 0;
}

/** The expert card's steps: a split scene's from every zone slot (done = done in every zone), else the card's own. */
export function sceneCardSteps(sc: ScenarioConfig): SceneCardSteps {
  if (!isZonedScenario(sc)) {
    return { scenarioDone: sc.scenarioResult !== null, foleyDone: !!sc.foleyResult, foleyCount: foleyCountOf(sc.foleyResult) };
  }
  const runs = sc.zoneRuns ?? [];
  const scenarioDone = allZoneScenariosReady(sc);
  return {
    scenarioDone,
    foleyDone: scenarioDone && runs.every((r) => !!r.foleyResult),
    foleyCount: runs.reduce((n, r) => n + foleyCountOf(r.foleyResult), 0),
  };
}

/** One-line summary of a collapsed expert scene card ('' before a scenario). */
export function sceneCardCollapsedInfo(sc: ScenarioConfig): string {
  const { scenarioDone, foleyDone, foleyCount } = sceneCardSteps(sc);
  const sounds = `${foleyCount} foley sound${foleyCount !== 1 ? 's' : ''}`;
  if (isZonedScenario(sc)) {
    const zones = sc.zoneRuns?.length ?? 0;
    if (foleyDone) return `(${sounds} · ${zones} zones)`;
    return scenarioDone ? `(${zones} zone scenarios)` : '';
  }
  if (foleyDone) return `(${sounds})`;
  return scenarioDone ? '(scenario generated)' : '';
}

/** Scenario and foley file ids of the zone slots (saved with the project, or the 24 h janitor deletes them). */
export function zoneFileIds(sc: Pick<ScenarioConfig, 'zoneRuns'>): string[] {
  return (sc.zoneRuns ?? []).flatMap((r) => [r.scenarioId, r.foleyResult?.foleyId].filter((id): id is string => !!id));
}

/** Zone groups that have a slot, in stored order (their order is the zone index the scenarist reads). */
function slotGroups(sc: Pick<ScenarioConfig, 'sceneGroups' | 'zoneRuns'>): SceneGroup[] {
  const runs = sc.zoneRuns ?? [];
  return (sc.sceneGroups ?? []).filter((g) => g.kind === 'zone' && !!g.zone && runs.some((r) => r.groupId === g.id));
}

/**
 * `scope` of a zone run's `/api/scenarist` body: the card's own scope, the zone outline as the area when the card has
 * none, and the zone context (title, index, count, people share, the other zones). The zone's objects are not focus
 * objects: the outline scopes the run, it does not centre it. Without that zone, the card's scope unchanged.
 */
export function zoneScenaristScope(
  sc: Pick<ScenarioConfig, 'sceneGroups' | 'zoneRuns'>,
  base: ScenaristScopePayload | undefined,
  groupId: string,
): ScenaristScopePayload | undefined {
  const zones = slotGroups(sc);
  const index = zones.findIndex((g) => g.id === groupId);
  const group = zones[index];
  if (!group?.zone) return base;
  return {
    focus_ids: base?.focus_ids ?? [],
    area: base?.area ?? group.zone.area,
    viewpoint: base?.viewpoint ?? null,
    zone: {
      title: group.name,
      index,
      count: zones.length,
      people_share: group.zone.peopleShare,
      other_titles: zones.filter((g) => g.id !== groupId).map((g) => g.name),
    },
  };
}

/** One zone group per kept zone (analysis order), its people share renormalised over the kept zones. */
function zoneGroupsFromProposals(proposals: AnalysisZone[], kept: { zoneId: string; title: string }[]): SceneGroup[] {
  const titles = new Map(kept.map((k) => [k.zoneId, k.title.trim()]));
  const chosen = proposals.filter((z) => titles.has(z.id));
  const total = chosen.reduce((sum, z) => sum + (z.people_share > 0 ? z.people_share : 0), 0);
  return chosen.map((z) => ({
    id: z.id,
    name: titles.get(z.id) || z.title,
    kind: 'zone' as const,
    zone: {
      area: z.outline,
      objectIds: [...z.object_ids],
      peopleShare: total > 0 ? Math.max(0, z.people_share) / total : null,
    },
  }));
}

/**
 * Scene-card update for the zones decision. 'single' (or nothing kept) records it; one kept zone makes a single
 * scene scoped to that zone's outline (a one-zone scene has no groups); two or more add one zone group and one
 * empty slot per zone.
 */
export function zoneDecisionPatch(
  card: Pick<ScenarioConfig, 'sceneGroups'>,
  proposals: AnalysisZone[],
  decision: ZonesDecision,
): Partial<ScenarioConfig> {
  const groups = decision === 'single' ? [] : zoneGroupsFromProposals(proposals, decision.kept);
  if (groups.length === 0) return { zonesDecision: 'single' };
  if (groups.length === 1) return { zonesDecision: 'single', sceneScope: { objectIds: [], area: groups[0].zone!.area } };
  return {
    zonesDecision: 'zones',
    sceneGroups: groups.reduce<SceneGroup[]>((all, g) => withSceneGroupAdded(all, g), card.sceneGroups ?? []),
    zoneRuns: groups.map((g) => emptyZoneRun(g.id, g.id)),
  };
}

/** The shared beds after a shared-beds result: the new beds, plus the ones already there under other ids (the crowd bed). */
export function mergeSharedBeds(current: { beds: SharedBed[] } | null | undefined, beds: SharedBed[]): SharedBed[] {
  const ids = new Set(beds.map((b) => b.id));
  return [...beds, ...(current?.beds ?? []).filter((b) => !ids.has(b.id))];
}

/**
 * The crowd murmur beds of a split scene (its points, utils/crowdBed.ts), once for the whole scene (its Shared group),
 * or none: the people and voices of every zone together, and no bed when the zones' foley or the shared beds already
 * hold one.
 */
export function zonedCrowdBeds(sc: ScenarioConfig): SharedBed[] {
  const runs = sc.zoneRuns ?? [];
  const scenarios = runs.flatMap((r) => (r.scenarioResult?.scenarios?.[0] ? [r.scenarioResult.scenarios[0]] : []));
  if (scenarios.length === 0) return [];
  const scenario: ScenarioItem = {
    ...scenarios[0],
    peopleCount: scenarios.reduce((n, s) => n + (s.peopleCount ?? 0), 0),
    hasSpeech: scenarios.some((s) => s.hasSpeech !== false),
  };
  const speech: SpeechResult = { speeches: runs.flatMap((r) => r.speechResult?.speeches ?? []), speechId: '' };
  const foley: FoleyResult = {
    scenarios: [{
      scenario_title: scenario.title,
      sound_events: [
        ...runs.flatMap((r) => (r.foleyResult?.scenarios ?? []).flatMap((s) => s.sound_events)),
        ...(sc.sharedBeds?.beds ?? []),
      ],
    }],
    foleyId: '',
    crowd: runs.map((r) => r.foleyResult?.crowd).find((c) => !!c?.prompt?.trim()) ?? null,
  };
  return buildCrowdBeds({ scenario, foley, speech, liveliness: sc.liveliness, includeSpeech: sc.includeSpeech });
}
