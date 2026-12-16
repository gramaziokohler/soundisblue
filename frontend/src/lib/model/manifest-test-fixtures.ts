/** Test helper: small manifests for the model library's tests. */

import type {
  ModelLayer,
  ModelManifest,
  ModelMaterial,
  ModelObject,
  ModelSource,
  ModelSourceKind,
  ModelStats,
  ModelWarning,
} from '@/types';

export const testLayer = (id: string, change: Partial<ModelLayer> = {}): ModelLayer => ({
  id, name: id, path: id, parent: null, visible: true, ...change,
});

export const testObject = (id: string, change: Partial<ModelObject> = {}): ModelObject => ({
  id, name: id, layer: 'walls', mesh: id, n_vertices: 3, n_triangles: 1,
  bbox: [0, 0, 0, 1, 1, 0], source_type: 'Mesh', visible: true, material: null, ...change,
});

export const testMaterial = (id: string, change: Partial<ModelMaterial> = {}): ModelMaterial => ({
  id, name: id, color: '#aaccdd', opacity: 1, roughness: 0.5, metalness: 0, emissive: '#000000', ...change,
});

export function testManifest(
  objects: ModelObject[],
  layers: ModelLayer[] = [],
  materials: ModelMaterial[] = [],
): ModelManifest {
  const kind: ModelSourceKind = 'upload';
  const source: ModelSource = { kind, file_name: 'hall.3dm', format: '3dm', units: 'm', scale_to_m: 1, up_axis: 'z' };
  const warnings: ModelWarning[] = [];
  const stats: ModelStats = { n_objects: objects.length, n_triangles: objects.length, n_skipped: 0 };
  return {
    format: 1, project_id: 'p1', revision: 1, parent_revision: null, created_at: '2026-12-14T00:00:00Z',
    source, layers, objects, materials, warnings, stats,
  };
}
