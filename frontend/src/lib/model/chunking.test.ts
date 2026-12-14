import { describe, expect, it } from 'vitest';
import { bucketOf, bucketResourceId, chunkCount, fnv1a } from './chunking';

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

  it('keeps bucket indices in range and spreads ids over every bucket', () => {
    const sizes = new Array<number>(16).fill(0);
    for (let i = 0; i < 1600; i++) sizes[bucketOf(`00000000-0000-4000-a000-${String(i).padStart(12, '0')}`, 16)] += 1;
    expect(sizes.reduce((sum, n) => sum + n, 0)).toBe(1600);
    expect(Math.min(...sizes)).toBeGreaterThan(50);
    expect(Math.max(...sizes)).toBeLessThan(200);
  });

  it('names a bucket revision', () => {
    expect(bucketResourceId('p1', 3, 7)).toBe('sib:p1:c3:r7');
  });
});
