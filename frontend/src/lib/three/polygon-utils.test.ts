import { describe, expect, it } from 'vitest';
import { polygonArea2D } from './polygon-utils';

describe('polygonArea2D', () => {
  it('measures a rectangle', () => {
    expect(polygonArea2D([[0, 0], [4, 0], [4, 3], [0, 3]])).toBeCloseTo(12);
  });

  it('does not depend on the winding order or the position', () => {
    const square: [number, number][] = [[10, 10], [10, 12], [12, 12], [12, 10]];
    expect(polygonArea2D(square)).toBeCloseTo(4);
    expect(polygonArea2D([...square].reverse())).toBeCloseTo(4);
  });

  it('measures a concave polygon', () => {
    // An L shape: a 2 x 2 square with a 1 x 1 notch.
    expect(polygonArea2D([[0, 0], [2, 0], [2, 1], [1, 1], [1, 2], [0, 2]])).toBeCloseTo(3);
  });

  it('is zero below three points', () => {
    expect(polygonArea2D([])).toBe(0);
    expect(polygonArea2D([[0, 0], [5, 5]])).toBe(0);
  });
});
