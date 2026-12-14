/**
 * What changed between two revisions of a project's model, and its impact. Mirrors `ModelRevisionImpactRequest` and
 * `ModelRevisionImpactResponse` in `backend/models/schemas.py` (`POST /api/projects/{id}/model/impact`).
 */

/** Changes at or below these thresholds never invalidate results. */
export interface ModelVersionTolerance {
  distance_m: number;
  angle_deg: number;
  area_ratio: number;
}

/** Acoustic region the report is scoped to: the whole model, or object ids and layer names or paths. */
export interface ModelVersionRegion {
  whole_model: boolean;
  ids: string[];
  layers: string[];
}

export interface ModelVersionPlacementPoint {
  id: string;
  position: [number, number, number];
}

export interface ModelRevisionImpactRequest {
  from_revision: number;
  to_revision: number;
  tolerance: ModelVersionTolerance;
  region: ModelVersionRegion | null;
  points: ModelVersionPlacementPoint[];
}

export type ModelVersionObjectStatus = 'changed' | 'added' | 'removed' | 'below_tolerance';

interface ModelVersionObjectChange {
  over_tolerance: boolean;
  kind: 'moved' | 'rotated' | 'scaled' | 'reshaped';
  moved_m: number;
  extent_change_m: number;
  area_change_ratio: number;
  scale: number | null;
  rotation_deg: number;
}

export interface ModelRevisionObjectImpact {
  /** The object's id, the same in every revision. */
  key: string;
  name: string;
  layer: string | null;
  application_id: string | null;
  raw_ids: string[];
  status: ModelVersionObjectStatus;
  in_region: boolean;
  /** Null for a rename or a layer move, for added and removed objects, and when nothing was measured. */
  change: ModelVersionObjectChange | null;
  /** Null when the name / layer stayed the same. */
  previous_name: string | null;
  previous_layer: string | null;
}

interface ModelRevisionRegionTotals {
  object_count: number;
  /** Null for a revision whose geometry was deleted. */
  area_m2: number | null;
  bounding_volume_m3: number;
}

interface ModelVersionPlacement {
  id: string;
  status: 'outside' | 'inside_object';
  object_name?: string | null;
  object_key?: string | null;
}

export interface ModelRevisionImpactReport {
  from_revision: number;
  to_revision: number;
  /** False when the geometry of a revision was deleted: changes are listed, not measured. */
  measured: boolean;
  tolerance: ModelVersionTolerance;
  counts: Record<ModelVersionObjectStatus, number>;
  region_counts: Record<ModelVersionObjectStatus, number>;
  objects: ModelRevisionObjectImpact[];
  region: { before: ModelRevisionRegionTotals; after: ModelRevisionRegionTotals };
  /** Null: not checked, because the newer revision's geometry was deleted. */
  placements: ModelVersionPlacement[] | null;
}
