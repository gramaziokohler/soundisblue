/**
 * Manifest of a local model, mirroring `ModelManifest` and its parts in `backend/models/schemas.py`
 * (and `ModelDiff` in `backend/services/model_versions.py`) field for field, as served.
 */

export type ModelSourceKind = 'upload' | 'plugin' | 'import' | 'restore';

/** Where a revision's geometry came from; file fields are empty for a live plugin push. */
export interface ModelSource {
  kind: ModelSourceKind;
  file_name: string | null;
  format: string | null;
  units: string;
  scale_to_m: number;
  up_axis: 'y' | 'z';
}

export interface ModelLayer {
  id: string;
  name: string;
  path: string;
  parent: string | null;
  /** False for a layer that was hidden in the source file: it starts hidden. */
  visible: boolean;
}

/** One mesh of the model; `id` is stable across revisions, `mesh` is the blob hash. */
export interface ModelObject {
  id: string;
  name: string;
  layer: string;
  mesh: string;
  n_vertices: number;
  n_triangles: number;
  /** min x, y, z, max x, y, z in metres. */
  bbox: number[];
  source_type: string;
  /** False for an object that starts hidden (e.g. a block instance on a hidden layer). */
  visible: boolean;
  /** Id in the manifest's `materials`; null: no render material (the viewer's default). */
  material: string | null;
}

/** A render material of the source file. Colours `#rrggbb`, the rest 0..1. */
export interface ModelMaterial {
  id: string;
  name: string;
  color: string;
  opacity: number;
  roughness: number;
  metalness: number;
  emissive: string;
}

/** Something the import skipped or changed, e.g. `no_render_mesh`. */
export interface ModelWarning {
  code: string;
  object_id: string | null;
  name: string | null;
  layer: string | null;
  source_type: string | null;
}

export interface ModelStats {
  n_objects: number;
  n_triangles: number;
  n_skipped: number;
}

/** The full content of one model revision. */
export interface ModelManifest {
  format: number;
  project_id: string;
  revision: number;
  parent_revision: number | null;
  created_at: string;
  source: ModelSource;
  layers: ModelLayer[];
  objects: ModelObject[];
  materials: ModelMaterial[];
  warnings: ModelWarning[];
  stats: ModelStats;
}

/** Object ids that differ between two revisions. An object can be changed, renamed and relayered at once. */
export interface ModelDiff {
  added: string[];
  removed: string[];
  changed: string[];
  renamed: string[];
  relayered: string[];
  /** Objects whose material looks different (colour, opacity, roughness, metalness, emissive), set ↔ unset included. */
  restyled: string[];
}
