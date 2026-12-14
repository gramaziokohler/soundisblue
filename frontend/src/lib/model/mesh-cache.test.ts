import { describe, expect, it } from 'vitest';
import { MeshCache } from './mesh-cache';

const mesh = () => ({ positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), indices: new Uint32Array([0, 1, 2]) });

describe('MeshCache', () => {
  it('hands out copies, so a consumed copy leaves the cached mesh intact', () => {
    const cache = new MeshCache();
    cache.set('h', mesh());
    const copy = cache.copy('h');
    copy?.positions.fill(9);
    copy?.indices.fill(9);
    expect(cache.copy('h')).toEqual(mesh());
  });

  it('returns null for an unknown hash', () => {
    expect(new MeshCache().copy('missing')).toBeNull();
  });

  it('prunes meshes that no revision uses any more', () => {
    const cache = new MeshCache();
    cache.set('old', mesh());
    cache.set('kept', mesh());
    cache.prune(new Set(['kept']));
    expect([cache.has('old'), cache.has('kept'), cache.size]).toEqual([false, true, 1]);
  });
});
