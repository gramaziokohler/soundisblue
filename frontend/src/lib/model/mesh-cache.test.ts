import { describe, expect, it, vi } from 'vitest';
import { MeshCache } from '@/lib/model/mesh-cache';
import { encodeBatch, encodeBlob, hashOf } from '@/lib/model/mesh-test-encoding';
import type { ModelObject } from '@/types';

const mesh = () => ({ positions: new Float64Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) });
const blob = () => encodeBlob(Array.from(mesh().positions), [0, 1, 2]);

const object = (hash: string): ModelObject => ({
  id: hash, name: '', layer: 'l', mesh: hash, n_vertices: 3, n_triangles: 1,
  bbox: [0, 0, 0, 1, 1, 0], source_type: 'Mesh', visible: true,
});

describe('MeshCache', () => {
  it('hands out copies, never the pristine arrays', () => {
    const cache = new MeshCache();
    const pristine = mesh();
    cache.set('h', pristine);
    const copy = cache.copy('h');
    expect(copy?.positions).not.toBe(pristine.positions);
    expect(copy?.indices).not.toBe(pristine.indices);
    copy?.positions.fill(9);
    copy?.indices.fill(9);
    expect(cache.copy('h')).toEqual(mesh());
  });

  it('returns null for an unknown hash', () => {
    expect(new MeshCache().copy('missing')).toBeNull();
  });

  it('retains the meshes of the loaded objects and drops the rest', () => {
    const cache = new MeshCache();
    cache.set('old', mesh());
    cache.set('kept', mesh());
    cache.retain([{ mesh: 'kept' }]);
    expect([cache.has('old'), cache.has('kept'), cache.size]).toEqual([false, true, 1]);
  });

  it('downloads only the hashes it does not hold', async () => {
    const cache = new MeshCache();
    cache.set(hashOf(1), mesh());
    const fetchBatch = vi.fn(async (hashes: string[]) => encodeBatch(hashes.map((hash) => [hash, blob()])));
    await cache.load([object(hashOf(1)), object(hashOf(2)), object(hashOf(2))], fetchBatch);
    expect(fetchBatch.mock.calls).toEqual([[[hashOf(2)]]]);
    expect(cache.copy(hashOf(2))).toEqual(mesh());
  });

  it('asks nothing when every mesh is cached', async () => {
    const fetchBatch = vi.fn(async () => new ArrayBuffer(0));
    const cache = new MeshCache();
    cache.set(hashOf(1), mesh());
    await cache.load([object(hashOf(1))], fetchBatch);
    expect(fetchBatch).not.toHaveBeenCalled();
  });

  it('fails when the response misses a mesh', async () => {
    const load = new MeshCache().load([object(hashOf(3))], async () => new ArrayBuffer(0));
    await expect(load).rejects.toThrow(hashOf(3));
  });
});
