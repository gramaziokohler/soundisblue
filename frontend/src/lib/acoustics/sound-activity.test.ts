import { describe, expect, it } from 'vitest';
import {
  activeSeconds,
  distanceBetween,
  overlapSeconds,
  sceneShare,
  soundIntervals,
} from './sound-activity';

describe('soundIntervals', () => {
  it('places explicit iterations with their own durations, clipped to the scene', () => {
    expect(soundIntervals(60, 2, [0, 10, 59], undefined, 0)).toEqual([[0, 2], [10, 12], [59, 60]]);
    expect(soundIntervals(60, 2, [10, 0], [4, 1], 0)).toEqual([[0, 1], [10, 14]]);
    expect(soundIntervals(60, 2, [70, -1], undefined, 0)).toEqual([]);
  });

  it('merges iterations that overlap', () => {
    expect(soundIntervals(60, 5, [0, 3], undefined, 0)).toEqual([[0, 8]]);
  });

  it('derives an auto loop from the interval gap', () => {
    expect(soundIntervals(30, 2, undefined, undefined, 8)).toEqual([[0, 2], [10, 12], [20, 22]]);
    expect(soundIntervals(30, 5, undefined, undefined, 0)).toEqual([[0, 30]]);
  });

  it('is empty for an empty scene or a silent sound', () => {
    expect(soundIntervals(0, 2, [0], undefined, 0)).toEqual([]);
    expect(soundIntervals(60, 0, undefined, undefined, 0)).toEqual([]);
  });
});

describe('activeSeconds and sceneShare', () => {
  it('sums the intervals of a sound', () => {
    expect(activeSeconds(60, 2, [0, 10, 59], undefined, 0)).toBeCloseTo(5);
    expect(activeSeconds(60, 2, [0, 10], [4, 1], 0)).toBeCloseTo(5);
    expect(activeSeconds(60, 2, [70], undefined, 0)).toBe(0);
    expect(activeSeconds(60, 2, undefined, undefined, 8)).toBeCloseTo(12);
    expect(activeSeconds(60, 5, undefined, undefined, 0)).toBeCloseTo(60);
  });

  it('gives the share of the scene a sound plays', () => {
    expect(sceneShare([[0, 15], [30, 45]], 60)).toBeCloseTo(0.5);
    expect(sceneShare([[0, 60]], 60)).toBe(1);
    expect(sceneShare([], 60)).toBe(0);
    expect(sceneShare([[0, 10]], 0)).toBe(0);
  });
});

describe('overlapSeconds', () => {
  it('is the time two sounds play together', () => {
    expect(overlapSeconds([[0, 10]], [[5, 20]])).toBeCloseTo(5);
    expect(overlapSeconds([[0, 2], [10, 12]], [[1, 11]])).toBeCloseTo(2);
    expect(overlapSeconds([[0, 60]], [[0, 2], [10, 12], [20, 22]])).toBeCloseTo(6); // a continuous bed
  });

  it('is zero for sounds that take turns', () => {
    expect(overlapSeconds([[0, 3], [6, 9]], [[3, 6], [9, 12]])).toBe(0);
    expect(overlapSeconds([], [[0, 10]])).toBe(0);
  });
});

describe('distanceBetween', () => {
  it('is the Euclidean distance, or null when a point is missing', () => {
    expect(distanceBetween([0, 0, 0], [3, 4, 0])).toBeCloseTo(5);
    expect(distanceBetween([0, 0, 0], null)).toBeNull();
    expect(distanceBetween(undefined, [1, 2, 3])).toBeNull();
  });
});
