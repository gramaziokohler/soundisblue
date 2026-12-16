import { describe, expect, it } from 'vitest';
import { positionsAroundCentre } from './positioning';
import { AREA_DRAWING, SIMPLE_MODE } from './constants';

const box = { min: [0, 0, 0] as [number, number, number], max: [10, 4, 3] as [number, number, number] };

describe('positionsAroundCentre', () => {
  it('puts one source on the footprint centre at hearing height', () => {
    expect(positionsAroundCentre(box, 1)).toEqual([[5, 2, AREA_DRAWING.HEARING_HEIGHT]]);
  });

  it('returns nothing for no source', () => {
    expect(positionsAroundCentre(box, 0)).toEqual([]);
  });

  it('spreads several sources evenly on a circle sized by the smaller side', () => {
    const positions = positionsAroundCentre(box, 4);
    const radius = 4 * SIMPLE_MODE.SOURCE_SPREAD_RATIO;
    expect(positions).toHaveLength(4);
    positions.forEach(([x, y, z]) => {
      expect(Math.hypot(x - 5, y - 2)).toBeCloseTo(radius);
      expect(z).toBe(AREA_DRAWING.HEARING_HEIGHT);
    });
    expect(positions[0][0]).toBeCloseTo(5 + radius);
    expect(positions[2][0]).toBeCloseTo(5 - radius);
  });

  it('caps the circle in a large room', () => {
    const big = { min: [0, 0, 0] as [number, number, number], max: [100, 100, 10] as [number, number, number] };
    const [[x]] = positionsAroundCentre(big, 2);
    expect(x - 50).toBeCloseTo(SIMPLE_MODE.SOURCE_SPREAD_MAX_M);
  });

  it('keeps a low room below its ceiling', () => {
    const low = { min: [0, 0, 0] as [number, number, number], max: [4, 4, 1] as [number, number, number] };
    expect(positionsAroundCentre(low, 1)[0][2]).toBe(1);
  });

  it('uses the origin without bounds', () => {
    const [[x, y, z]] = positionsAroundCentre(null, 1);
    expect([x, y, z]).toEqual([0, 0, AREA_DRAWING.HEARING_HEIGHT]);
    expect(positionsAroundCentre(null, 3)).toHaveLength(3);
  });
});
