import { describe, expect, it } from 'vitest';
import type { AnalysisConfig } from '@/types';
import type { ScenarioConfig } from '@/types/analysis';
import type { AnalysisZone } from '@/types/analysis';
import {
  analyzedSpaceTitle,
  composerReanalysis,
  deriveObservedSceneStep,
  getSceneSettingsRows,
  getSceneTitle,
  latestAnalyzedContextIndex,
  reanalysisContext,
  shouldAskZones,
} from './sceneWorkflow';
import { CARD_TYPE_LABELS } from '@/types/card';
import { SIMPLE_MODE } from './constants';

// Test fixtures: only the fields the helpers read.
const analyzed = (spaceTitle?: string) =>
  ({ type: 'model-analysis', analysisResult: { analysisId: 'a', architecturalObjects: [], spaceTitle } }) as unknown as AnalysisConfig;
const unanalyzed = { type: 'model-analysis' } as unknown as AnalysisConfig;
const scenario = { type: 'scenario' } as unknown as AnalysisConfig;

describe('latestAnalyzedContextIndex', () => {
  it('picks the newest analyzed model card', () => {
    expect(latestAnalyzedContextIndex([analyzed('Office'), scenario, analyzed('Library'), unanalyzed])).toBe(2);
  });

  it('returns -1 without an analysis', () => {
    expect(latestAnalyzedContextIndex([unanalyzed, scenario])).toBe(-1);
    expect(latestAnalyzedContextIndex([])).toBe(-1);
  });
});

describe('analyzedSpaceTitle', () => {
  it('reads the trimmed space title of a model analysis', () => {
    expect(analyzedSpaceTitle(analyzed('  Open-plan office '))).toBe('Open-plan office');
  });

  it('is empty for other cards, no title or no card', () => {
    expect(analyzedSpaceTitle(analyzed())).toBe('');
    expect(analyzedSpaceTitle(scenario)).toBe('');
    expect(analyzedSpaceTitle(undefined)).toBe('');
  });
});

describe('reanalysisContext', () => {
  it('puts the typology before the prompt', () => {
    expect(reanalysisContext(' Lunch rush ', ' Café ')).toBe(`${SIMPLE_MODE.SPACE_TYPOLOGY_CONTEXT_PREFIX}Café. Lunch rush`);
  });

  it('keeps only the part that is given', () => {
    expect(reanalysisContext('', 'Café')).toBe(`${SIMPLE_MODE.SPACE_TYPOLOGY_CONTEXT_PREFIX}Café.`);
    expect(reanalysisContext('Lunch rush', '  ')).toBe('Lunch rush');
  });

  it('accepts an empty typology and prompt: the model analysis infers the typology itself', () => {
    expect(reanalysisContext('', '')).toBe('');
  });
});

describe('composerReanalysis', () => {
  const base = { canReanalyze: true, typed: '', analyzedTitle: 'Café', forceReanalyze: false };

  it('keeps the analysis when nothing changed', () => {
    expect(composerReanalysis(base)).toEqual({ reanalyze: false, spaceTypology: '' });
    expect(composerReanalysis({ ...base, typed: ' Café ' })).toEqual({ reanalyze: false, spaceTypology: '' });
  });

  it('re-analyzes with the typology the user wrote', () => {
    expect(composerReanalysis({ ...base, typed: ' Library ' })).toEqual({ reanalyze: true, spaceTypology: 'Library' });
  });

  it('re-analyzes with an empty typology when the user removed it (the LLM infers it)', () => {
    expect(composerReanalysis({ ...base, forceReanalyze: true })).toEqual({ reanalyze: true, spaceTypology: '' });
  });

  it('prefers the written typology over a forced re-analysis', () => {
    expect(composerReanalysis({ ...base, typed: 'Library', forceReanalyze: true })).toEqual({
      reanalyze: true,
      spaceTypology: 'Library',
    });
  });

  it('never re-analyzes when the account or the model cannot', () => {
    expect(composerReanalysis({ ...base, canReanalyze: false, typed: 'Library', forceReanalyze: true })).toEqual({
      reanalyze: false,
      spaceTypology: '',
    });
  });
});

describe('getSceneSettingsRows: where and point of view', () => {
  const card = (over: Partial<ScenarioConfig> = {}) =>
    ({ type: 'scenario', userContext: 'coffee', peopleCount: null, likeliness: 5, ...over }) as unknown as ScenarioConfig;
  const receivers = [{ id: 'r1', name: 'Desk', position: [0, 0, 1.6] as [number, number, number] }];
  const row = (rows: { label: string; value: string }[], label: string) => rows.find((r) => r.label === label)?.value;

  it('shows neither row for a whole-model scene without a viewpoint', () => {
    const rows = getSceneSettingsRows(card(), undefined, '', receivers);
    expect(row(rows, 'Where')).toBeUndefined();
    expect(row(rows, 'Point of view')).toBeUndefined();
  });

  it('shows the scope and the linked listener name', () => {
    const rows = getSceneSettingsRows(
      card({ sceneScope: { objectIds: ['a', 'b', 'c'], area: null }, viewpointListenerId: 'r1' }), undefined, '', receivers,
    );
    expect(row(rows, 'Where')).toBe('3 objects');
    expect(row(rows, 'Point of view')).toBe('Desk');
  });

  it('drops the point of view of a removed listener', () => {
    const rows = getSceneSettingsRows(card({ viewpointListenerId: 'gone' }), undefined, '', receivers);
    expect(row(rows, 'Point of view')).toBeUndefined();
  });
});

describe('shouldAskZones', () => {
  const zone = (id: string) =>
    ({ id, title: id, typology: id, object_ids: [], people_share: 0.5, outline: { polygon: [], z_min: 0, z_max: 3 } }) as AnalysisZone;
  const base = {
    zones: [zone('zone_1'), zone('zone_2')],
    scope: undefined,
    zonesDecision: undefined,
    hasZoneGroups: false,
    hasScenario: false,
    hasSounds: false,
    isMember: true,
  };

  it('asks a member with 2+ zones and a whole-model scene', () => {
    expect(shouldAskZones(base)).toBe(true);
  });

  it('does not ask for no zone or a single zone', () => {
    expect(shouldAskZones({ ...base, zones: [] })).toBe(false);
    expect(shouldAskZones({ ...base, zones: undefined })).toBe(false);
    expect(shouldAskZones({ ...base, zones: [zone('zone_1')] })).toBe(false);
  });

  it('does not ask when the scene has an explicit area or picked objects', () => {
    const area = { polygon: [[0, 0], [1, 0], [1, 1]] as [number, number][], z_min: 0, z_max: 3 };
    expect(shouldAskZones({ ...base, scope: { objectIds: [], area } })).toBe(false);
    expect(shouldAskZones({ ...base, scope: { objectIds: ['o1'], area: null } })).toBe(false);
    // An empty saved scope is the whole model.
    expect(shouldAskZones({ ...base, scope: { objectIds: [], area: null } })).toBe(true);
  });

  it('does not ask a free account, or once the decision is made', () => {
    expect(shouldAskZones({ ...base, isMember: false })).toBe(false);
    expect(shouldAskZones({ ...base, zonesDecision: 'single' })).toBe(false);
    expect(shouldAskZones({ ...base, zonesDecision: 'zones' })).toBe(false);
    expect(shouldAskZones({ ...base, hasZoneGroups: true })).toBe(false);
  });

  it('does not pause a scene that already has a scenario or sound cards (made before zones existed, or by hand)', () => {
    expect(shouldAskZones({ ...base, hasScenario: true })).toBe(false);
    expect(shouldAskZones({ ...base, hasSounds: true })).toBe(false);
  });
});

describe('getSceneTitle: a scene split into zones', () => {
  const withTitle = (title: string) => ({ scenarios: [{ title }] });
  const zoneRun = (groupId: string, title?: string) => ({
    groupId, zoneId: groupId, scenarioResult: title ? withTitle(title) : null, scenarioId: null, foleyResult: null, selectedFoleyKeys: [], speechResult: null, speechId: null,
  });
  const zoned = (extra: Record<string, unknown> = {}, runs = [zoneRun('a'), zoneRun('b')]) =>
    ({ type: 'scenario', zoneRuns: runs, scenarioResult: null, ...extra }) as unknown as AnalysisConfig;

  it('uses the name the user gave', () => {
    expect(getSceneTitle(zoned({ display_name: 'Lunch rush' }), 'Scene 1', 'Cafe')).toBe('Lunch rush');
  });

  it('then the analysed space title', () => {
    expect(getSceneTitle(zoned(), 'Scene 1', ' Open-plan office ')).toBe('Open-plan office');
  });

  it('then the first zone scenario title', () => {
    const config = zoned({}, [zoneRun('a'), zoneRun('b', 'Quiet corner'), zoneRun('c', 'Bar')]);
    expect(getSceneTitle(config, 'Scene 1')).toBe('Quiet corner');
  });

  it('then the first words of the prompt, never the generic type label', () => {
    expect(getSceneTitle(zoned({ userContext: 'A busy  lunch hour' }), 'Scene 1')).toBe('A busy lunch hour');
  });

  it('keeps a single scene on its scenario title before the space title', () => {
    const single = { type: 'scenario', scenarioResult: withTitle('Rush hour') } as unknown as AnalysisConfig;
    expect(getSceneTitle(single, 'Scene 1', 'Cafe')).toBe('Rush hour');
  });

  it('falls back to the type label only when nothing else exists', () => {
    expect(getSceneTitle(zoned(), 'Scene 1')).toBe(CARD_TYPE_LABELS.scenario);
  });
});

describe('deriveObservedSceneStep: a scene split into zones', () => {
  const slot = (groupId: string, scenarioId: string | null) => ({
    groupId, zoneId: groupId, scenarioResult: null, scenarioId, foleyResult: null, selectedFoleyKeys: [], speechResult: null, speechId: null,
  });
  const zoned = (ids: (string | null)[]) =>
    ({ type: 'scenario', scenarioId: null, zoneRuns: ids.map((id, i) => slot(`zone_${i}`, id)) }) as unknown as AnalysisConfig;
  const observe = (scenario: AnalysisConfig) => deriveObservedSceneStep({
    scenario,
    soundIndices: [],
    activeGenerationCardIndices: [],
    orchestrating: false,
    scenarioAnalyzing: true,
    contextAnalyzing: false,
  });

  it('stays on the scenario step until every zone has its scenario', () => {
    expect(observe(zoned(['s1', null]))).toBe('scenario');
    expect(observe(zoned(['s1', 's2']))).toBe('foley');
  });
});
