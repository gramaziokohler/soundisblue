import { describe, expect, it } from 'vitest';
import type { DrawnArea } from '@/types/area-drawing';
import type { ReceiverData } from '@/types/receiver';
import type { SceneScope } from '@/types/sceneWorkflow';
import { SCENE_SCOPE } from './constants';
import {
  areaToOutline,
  buildScenaristScope,
  cardScopeLabel,
  emptySceneScope,
  isSceneScopeEmpty,
  sceneScopeLabel,
  outlineToDrawnArea,
  toCardScope,
} from './sceneScope';
import { polygonArea2D } from '@/lib/three/polygon-utils';

// Test fixture: only the field the label reads.
const area = (projectedVertices: [number, number][]) => ({ projectedVertices }) as unknown as DrawnArea;

/** A drawn area from world positions; projectedVertices are plane-local and must never be read as world XY. */
function drawnArea(positions: [number, number, number][], normal: [number, number, number]): DrawnArea {
  return {
    cardIndex: 0,
    vertices: positions.map((position) => ({ position, normal })),
    planeOrigin: positions[0],
    planeNormal: normal,
    projectedVertices: positions.map((_, i) => [100 + i, -100 - i]),
    labelPosition: positions[0],
    displayName: 'Area',
  };
}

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

describe('areaToOutline', () => {
  it('keeps the world XY of a floor polygon, from its lowest vertex up', () => {
    const floor = drawnArea([[2, 3, 1.2], [8, 3, 1.2], [8, 9, 1.25], [2, 9, 1.2]], [0, 0, 1]);
    expect(areaToOutline(floor)).toEqual({
      polygon: [[2, 3], [8, 3], [8, 9], [2, 9]],
      z_min: 1.2,
      z_max: 1.2 + SCENE_SCOPE.AREA_HEIGHT_M,
    });
  });

  it('turns a wall area into its XY bounding rectangle grown by the margin', () => {
    const wall = drawnArea([[0, 2, 0.5], [4, 2, 0.5], [4, 2, 2.5], [0, 2, 2.5]], [0, 1, 0]);
    const m = SCENE_SCOPE.WALL_MARGIN_M;
    expect(areaToOutline(wall)).toEqual({
      polygon: [[-m, 2 - m], [4 + m, 2 - m], [4 + m, 2 + m], [-m, 2 + m]],
      z_min: 0.5,
      z_max: 0.5 + SCENE_SCOPE.AREA_HEIGHT_M,
    });
  });
});

describe('toCardScope', () => {
  it('saves nothing for the whole model', () => {
    expect(toCardScope(emptySceneScope())).toBeUndefined();
  });

  it('keeps the picked objects and saves a drawn area as a world outline', () => {
    expect(toCardScope({ objectIds: ['a'], area: null })).toEqual({ objectIds: ['a'], area: null });
    const floor = drawnArea([[0, 0, 0], [2, 0, 0], [2, 2, 0]], [0, 0, 1]);
    expect(toCardScope({ objectIds: [], area: floor })?.area?.polygon).toEqual([[0, 0], [2, 0], [2, 2]]);
  });
});

describe('cardScopeLabel', () => {
  it('is null for the whole model', () => {
    expect(cardScopeLabel(undefined)).toBeNull();
    expect(cardScopeLabel({ objectIds: [], area: null })).toBeNull();
  });

  it('counts objects or gives the outline footprint', () => {
    expect(cardScopeLabel({ objectIds: ['a', 'b'], area: null })).toBe('2 objects');
    const outline = { polygon: [[0, 0], [6, 0], [6, 6.4], [0, 6.4]] as [number, number][], z_min: 0, z_max: 3 };
    expect(cardScopeLabel({ objectIds: [], area: outline })).toBe('Area · 38 m²');
  });
});

describe('buildScenaristScope', () => {
  const desk: ReceiverData = { id: 'r1', name: 'Desk', position: [1, 2, 1.6], yaw: 0, pitch: 0, focalLength: 30 };
  const outline = { polygon: [[0, 0], [1, 0], [1, 1]] as [number, number][], z_min: 0, z_max: 3 };

  it('sends nothing for a whole-model scene without a viewpoint', () => {
    expect(buildScenaristScope({}, [desk])).toBeUndefined();
    expect(buildScenaristScope({ sceneScope: { objectIds: [], area: null }, viewpointListenerId: null }, [desk])).toBeUndefined();
  });

  it('sends the focus objects and the area', () => {
    expect(buildScenaristScope({ sceneScope: { objectIds: ['a', 'b'], area: outline } }, [])).toEqual({
      focus_ids: ['a', 'b'],
      area: outline,
      viewpoint: null,
      zone: null,
    });
  });

  it('resolves the viewpoint from the linked listener at call time', () => {
    const scope = buildScenaristScope({ viewpointListenerId: 'r1' }, [desk]);
    expect(scope?.focus_ids).toEqual([]);
    expect(scope?.area).toBeNull();
    expect(scope?.viewpoint?.listener_name).toBe('Desk');
    expect(scope?.viewpoint?.position).toEqual([1, 2, 1.6]);
    expect(scope?.viewpoint?.focal_length_mm).toBe(30);
  });

  it('drops a viewpoint whose listener no longer exists', () => {
    expect(buildScenaristScope({ viewpointListenerId: 'gone' }, [desk])).toBeUndefined();
    expect(buildScenaristScope({ sceneScope: { objectIds: ['a'], area: null }, viewpointListenerId: 'gone' }, [desk])?.viewpoint)
      .toBeNull();
  });
});

describe('outlineToDrawnArea', () => {
  const outline = { polygon: [[0, 0], [4, 0], [4, 3], [0, 3]] as [number, number][], z_min: 1.5, z_max: 4.5 };

  it('lays the outline flat at its floor height, facing up', () => {
    const drawn = outlineToDrawnArea(outline, -3, 'Kitchen');
    expect(drawn.cardIndex).toBe(-3);
    expect(drawn.displayName).toBe('Kitchen');
    expect(drawn.planeNormal).toEqual([0, 0, 1]);
    expect(drawn.vertices.map((v) => v.position)).toEqual([[0, 0, 1.5], [4, 0, 1.5], [4, 3, 1.5], [0, 3, 1.5]]);
    expect(drawn.labelPosition).toEqual([2, 1.5, 1.5]);
  });

  it('keeps the footprint area and round-trips through areaToOutline', () => {
    const drawn = outlineToDrawnArea(outline, -3, 'Kitchen');
    expect(polygonArea2D(drawn.projectedVertices)).toBeCloseTo(12);
    expect(areaToOutline(drawn).polygon).toEqual(outline.polygon);
  });
});
