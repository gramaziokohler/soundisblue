import { describe, expect, it } from 'vitest';
import { bucketOf } from '@/lib/model/chunking';
import { bucketsToReload, diffManifests } from '@/lib/model/model-diff';
import type { ModelDiff, ModelManifest, ModelObject } from '@/types';

const object = (id: string, change: Partial<ModelObject> = {}): ModelObject => ({
  id, name: id, layer: 'walls', mesh: `mesh-${id}`, n_vertices: 3, n_triangles: 1,
  bbox: [0, 0, 0, 1, 1, 0], source_type: 'Mesh', visible: true, ...change,
});

const manifest = (objects: ModelObject[]): ModelManifest => ({
  format: 1, project_id: 'p', revision: 1, parent_revision: null, created_at: '2026-12-14T00:00:00Z',
  source: { kind: 'upload', file_name: 'hall.3dm', format: '3dm', units: 'm', scale_to_m: 1, up_axis: 'z' },
  layers: [], objects, warnings: [], stats: { n_objects: objects.length, n_triangles: objects.length, n_skipped: 0 },
});

const EMPTY: ModelDiff = { added: [], removed: [], changed: [], renamed: [], relayered: [] };

describe('diffManifests', () => {
  const before = manifest([object('a'), object('b'), object('c'), object('d')]);

  it('finds nothing between equal revisions, whatever their order', () => {
    expect(diffManifests(before, manifest([...before.objects].reverse()))).toEqual(EMPTY);
  });

  it('sorts every difference into its category', () => {
    const after = manifest([
      object('a', { mesh: 'other' }),
      object('b', { name: 'renamed' }),
      object('c', { layer: 'floor' }),
      object('e'),
    ]);
    expect(diffManifests(before, after)).toEqual({
      added: ['e'], removed: ['d'], changed: ['a'], renamed: ['b'], relayered: ['c'],
    });
  });

  it('lists an object in each category that applies to it', () => {
    const after = manifest([object('a', { mesh: 'other', name: 'n', layer: 'l' })]);
    expect(diffManifests(manifest([object('a')]), after)).toEqual({
      ...EMPTY, changed: ['a'], renamed: ['a'], relayered: ['a'],
    });
  });
});

describe('bucketsToReload', () => {
  it('reloads the buckets of added, changed and removed ids', () => {
    const diff = { ...EMPTY, added: ['a'], changed: ['b'], removed: ['c'] };
    expect(bucketsToReload(diff, 16)).toEqual(new Set(['a', 'b', 'c'].map((id) => bucketOf(id, 16))));
  });

  it('reloads nothing when only names or layers changed', () => {
    expect(bucketsToReload({ ...EMPTY, renamed: ['a'], relayered: ['b'] }, 16).size).toBe(0);
  });
});
