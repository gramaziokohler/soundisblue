import { describe, expect, it } from 'vitest';
import type { AnalysisConfig } from '@/types';
import { analyzedSpaceTitle, latestAnalyzedContextIndex, reanalysisContext } from './sceneWorkflow';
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
});
