import { describe, expect, it } from 'vitest';
import { bucketOf, bucketResourceId, chunkCount, fnv1a, groupByBucket } from './chunking';

describe('chunking', () => {
  it('matches the published FNV-1a 32-bit test vectors', () => {
    expect(fnv1a('')).toBe(0x811c9dc5);
    expect(fnv1a('a')).toBe(0xe40c292c);
    expect(fnv1a('foobar')).toBe(0xbf9cf968);
  });

  it('adds one bucket per 150k triangles, between 1 and 16', () => {
    expect(chunkCount(0, 0)).toBe(1);
    expect(chunkCount(150_000, 0)).toBe(1);
    expect(chunkCount(150_001, 0)).toBe(2);
    expect(chunkCount(307_200, 600)).toBe(3);
    expect(chunkCount(50_000_000, 10)).toBe(16);
  });

  it('counts many light objects as much as their triangles', () => {
    expect(chunkCount(0, 1_801)).toBe(2);
    expect(chunkCount(150_000, 1_800)).toBe(2);
    expect(chunkCount(720_000, 40_000)).toBe(16);
  });

  it('gives the fixtures of the viewer spike their bucket counts', () => {
    // [objects, segments] of scripts/gen-model-spike-fixtures.mjs; segments² × 2 triangles per object.
    const fixtures = [[600, 16], [360, 5], [2400, 16], [20_000, 6], [40_000, 5], [40_000, 3]];
    expect(fixtures.map(([n, s]) => chunkCount(n * s * s * 2, n))).toEqual([3, 1, 10, 16, 16, 16]);
  });

  const ids = Array.from({ length: 40_000 }, (_, i) => `00000000-0000-4000-a000-${String(i).padStart(12, '0')}`);

  it('keeps an id in its bucket, whatever else the model holds', () => {
    const objects = ids.slice(0, 100).map((id) => ({ id }));
    const all = groupByBucket(objects, 16);
    const fewer = groupByBucket(objects.slice(50).reverse(), 16);
    fewer.forEach((bucket, i) => {
      for (const object of bucket) {
        expect(all[i]).toContain(object);
        expect(bucketOf(object.id, 16)).toBe(i);
      }
    });
  });

  it('spreads 40 000 ids roughly evenly over the buckets', () => {
    const sizes = groupByBucket(ids.map((id) => ({ id })), 16).map((bucket) => bucket.length);
    expect(sizes.reduce((sum, n) => sum + n, 0)).toBe(40_000);
    expect(Math.min(...sizes)).toBeGreaterThan(2_250);
    expect(Math.max(...sizes)).toBeLessThan(2_750);
  });

  it('names a bucket revision', () => {
    expect(bucketResourceId('p1', 3, 7)).toBe('sib:p1:c3:r7');
  });
});
