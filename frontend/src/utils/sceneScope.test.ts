import { describe, expect, it } from 'vitest';
import type { DrawnArea } from '@/types/area-drawing';
import type { SceneScope } from '@/types/sceneWorkflow';
import { emptySceneScope, isSceneScopeEmpty, sceneScopeLabel } from './sceneScope';

// Test fixture: only the field the label reads.
const area = (projectedVertices: [number, number][]) => ({ projectedVertices }) as unknown as DrawnArea;

describe('sceneScopeLabel', () => {
  it('says "Whole model" for an empty scope', () => {
    expect(sceneScopeLabel(emptySceneScope())).toBe('Whole model');
  });

  it('counts the picked objects', () => {
    expect(sceneScopeLabel({ objectIds: ['a'], area: null })).toBe('1 object');
    expect(sceneScopeLabel({ objectIds: ['a', 'b', 'c'], area: null })).toBe('3 objects');
  });

  it('gives the rounded footprint of a drawn area', () => {
    const scope: SceneScope = { objectIds: [], area: area([[0, 0], [6, 0], [6, 6.4], [0, 6.4]]) };
    expect(sceneScopeLabel(scope)).toBe('Area · 38 m²');
  });
});

describe('isSceneScopeEmpty', () => {
  it('is true only without objects and without an area', () => {
    expect(isSceneScopeEmpty(emptySceneScope())).toBe(true);
    expect(isSceneScopeEmpty({ objectIds: ['a'], area: null })).toBe(false);
    expect(isSceneScopeEmpty({ objectIds: [], area: area([]) })).toBe(false);
  });
});
