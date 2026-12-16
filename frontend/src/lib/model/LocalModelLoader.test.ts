import { describe, expect, it, vi } from 'vitest';

vi.mock('@speckle/viewer', async () => (await import('./fake-viewer')).speckleViewerStub);

import type { WorldTree } from '@speckle/viewer';
import { LocalModelLoader } from './LocalModelLoader';
import { testMaterial } from './manifest-test-fixtures';
import { MeshCache } from './mesh-cache';

interface ParsedNode {
  id: string;
  raw: Record<string, unknown>;
}

/** Records the nodes the loader adds; only what `load()` calls. */
function fakeTree() {
  const nodes: ParsedNode[] = [];
  const tree = {
    parse: (node: ParsedNode) => node,
    addSubtree: () => {},
    addNode: (node: ParsedNode) => { nodes.push(node); },
    getRenderTree: () => ({ buildRenderTree: async () => true }),
  };
  // The fake implements only what the loader calls.
  return { tree: tree as unknown as WorldTree, nodes };
}

describe('LocalModelLoader', () => {
  it('gives an object with a material its render material, and leaves one without to the viewer default', async () => {
    const cache = new MeshCache();
    cache.set('m', { positions: new Float64Array(9), indices: new Uint32Array(3) });
    const glass = testMaterial('glass', { color: '#336699', opacity: 0.3 });
    const objects = [
      { id: 'a', name: 'a', mesh: 'm', material: glass },
      { id: 'b', name: 'b', mesh: 'm', material: null },
    ];
    const { tree, nodes } = fakeTree();

    expect(await new LocalModelLoader(tree, 'r', objects, cache).load()).toBe(true);

    const [withMaterial, without] = nodes.map((node) => node.raw);
    expect(withMaterial.renderMaterial).toEqual({
      id: 'glass', diffuse: 0x336699, emissive: 0, opacity: 0.3, roughness: 0.5, metalness: 0,
    });
    expect(without).not.toHaveProperty('renderMaterial');
  });
});
