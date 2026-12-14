/**
 * What changed between two revisions of a local model, with its impact: the report of
 * `compute_revision_impact` in `backend/services/model_version_impact_service.py`.
 */

import type {
  ModelVersionImpactReport,
  ModelVersionImpactRequest,
  ModelVersionObjectImpact,
} from '@/types/modelVersionImpact';

export interface ModelRevisionImpactRequest
  extends Pick<ModelVersionImpactRequest, 'tolerance' | 'region' | 'points'> {
  from_revision: number;
  to_revision: number;
}

interface ModelRevisionObjectImpact extends ModelVersionObjectImpact {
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

export interface ModelRevisionImpactReport
  extends Pick<ModelVersionImpactReport, 'tolerance' | 'counts' | 'region_counts'> {
  from_revision: number;
  to_revision: number;
  /** False when the geometry of a revision was deleted: changes are listed, not measured. */
  measured: boolean;
  objects: ModelRevisionObjectImpact[];
  region: { before: ModelRevisionRegionTotals; after: ModelRevisionRegionTotals };
  /** Null: not checked, because the newer revision's geometry was deleted. */
  placements: ModelVersionImpactReport['placements'] | null;
}
