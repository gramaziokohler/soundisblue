import { describe, expect, it } from 'vitest';
import { testManifest, testObject } from '@/lib/model/manifest-test-fixtures';
import { manifestBounds } from '@/lib/model/model-bounds';

describe('manifestBounds', () => {
  it('is the union of every object bbox', () => {
    const manifest = testManifest([
      testObject('a', { bbox: [0, 1, 2, 3, 4, 5] }),
      testObject('b', { bbox: [-2, 3, 0, 1, 9, 2] }),
    ]);
    expect(manifestBounds(manifest)).toEqual({ min: [-2, 1, 0], max: [3, 9, 5] });
  });

  it('is null with no manifest or no object', () => {
    expect(manifestBounds(null)).toBeNull();
    expect(manifestBounds(testManifest([]))).toBeNull();
  });

  it('skips objects without a usable bbox', () => {
    const manifest = testManifest([
      testObject('a', { bbox: [] }),
      testObject('b', { bbox: [0, 0, 0, NaN, 1, 1] }),
      testObject('c', { bbox: [1, 1, 1, 2, 2, 2] }),
    ]);
    expect(manifestBounds(manifest)).toEqual({ min: [1, 1, 1], max: [2, 2, 2] });
    expect(manifestBounds(testManifest([testObject('a', { bbox: [] })]))).toBeNull();
  });

  it('returns the same box for the same manifest', () => {
    const manifest = testManifest([testObject('a')]);
    expect(manifestBounds(manifest)).toBe(manifestBounds(manifest));
  });
});
