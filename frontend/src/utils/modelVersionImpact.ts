/**
 * Request builders, rules and formatters for the impact reports of a model change.
 *
 * The acoustic region is sent as the ids of its objects and of the objects with a material (the same in every
 * version), plus its layer names, so that objects added to or removed from those layers count too.
 */

import { useAcousticLayerStore, toBackendGeometryIds } from '@/store/acousticLayerStore';
import { useAcousticMaterialStore } from '@/store/acousticMaterialStore';
import { useReceiversStore } from '@/store/receiversStore';
import { useSoundscapeStore, promptMatchesCard } from '@/store/soundscapeStore';
import type { RevisionImpactEntry } from '@/store/modelReviewSlice';
import type {
  ModelRevisionImpactReport,
  ModelRevisionImpactRequest,
  ModelRevisionObjectImpact,
  ModelVersionPlacementPoint,
  ModelVersionRegion,
  ModelVersionTolerance,
} from '@/types';
import type { SimulationConfig } from '@/types/acoustics';
import { MODEL_LAYER_SEPARATOR } from '@/utils/constants';

/** Region name used by the Object Explorer for ad-hoc picks (not a real layer). */
const CUSTOM_SELECTION_NAME = 'Custom selection';

const PLACEMENT_RECEIVER_PREFIX = 'receiver:';
const PLACEMENT_SOUND_PREFIX = 'sound:';

function regionFrom(
  isWholeModel: boolean,
  geometryIds: string[],
  layerNames: string[],
  materialKeys: string[],
): ModelVersionRegion | null {
  const layers = layerNames.filter((n) => n && n !== CUSTOM_SELECTION_NAME);
  const ids = Array.from(new Set([...toBackendGeometryIds(geometryIds), ...toBackendGeometryIds(materialKeys)]));
  if (isWholeModel || (ids.length === 0 && layers.length === 0)) return { whole_model: true, ids: [], layers: [] };
  return { whole_model: false, ids, layers };
}

/** The live acoustic region of the loaded model. */
export function buildLiveRegion(): ModelVersionRegion | null {
  const layer = useAcousticLayerStore.getState();
  const materials = useAcousticMaterialStore.getState().materialAssignments;
  return regionFrom(
    layer.isWholeModel,
    layer.selectedAcousticGeometryIds,
    layer.selectedAcousticLayerNames,
    Array.from(materials.keys()),
  );
}

/** The region a simulation card was simulated with (its snapshot + its materials). */
function buildCardRegion(config: SimulationConfig): ModelVersionRegion | null {
  const sel = config.speckleAcousticSelection;
  const assignments = (config as { speckleMaterialAssignments?: Record<string, string> }).speckleMaterialAssignments ?? {};
  return regionFrom(
    sel?.isWholeModel ?? false,
    sel?.geometryIds ?? [],
    sel?.nodeNames ?? [],
    Object.keys(assignments),
  );
}

/** Revision a completed card ran on when another one is on screen, else null. */
function otherSimulatedRevision(config: SimulationConfig, loadedRevision: number | null): number | null {
  const ranOn = config.state === 'completed' ? config.simulatedRevision : undefined;
  return ranOn === undefined || loadedRevision === null || ranOn === loadedRevision ? null : ranOn;
}

/** Not among the project's revisions: the card came out of a project file, which only holds the latest one. */
const isForeignRevision = (revision: number) => revision < 1;

/**
 * Impact request for a completed simulation card: from the revision it ran on to the one on screen, scoped to its own
 * region. `null` when there is nothing to compare.
 */
export function buildSimulationImpactRequest(
  config: SimulationConfig,
  loadedRevision: number | null,
  tolerance: ModelVersionTolerance,
): ModelRevisionImpactRequest | null {
  const from = otherSimulatedRevision(config, loadedRevision);
  if (from === null || loadedRevision === null || isForeignRevision(from)) return null;
  return { from_revision: from, to_revision: loadedRevision, tolerance, region: buildCardRegion(config), points: [] };
}

/**
 * How a simulation card stands to the model on screen:
 * - `current`: it ran on this revision, or there is nothing to say;
 * - `checking`: the impact report is on its way;
 * - `unchanged`: another revision, but none of its acoustic objects differs (a rename does not count);
 * - `outdated`: its acoustic objects changed above tolerance, came or went;
 * - `unknown`: another revision that cannot be compared.
 */
export type SimulationModelState = 'current' | 'checking' | 'unchanged' | 'outdated' | 'unknown';

export function simulationModelState(
  config: SimulationConfig,
  loadedRevision: number | null,
  impact: Pick<RevisionImpactEntry, 'status' | 'report'> | null,
): SimulationModelState {
  const from = otherSimulatedRevision(config, loadedRevision);
  if (from === null) return 'current';
  if (isForeignRevision(from) || impact?.status === 'error') return 'unknown';
  if (!impact?.report) return 'checking';
  return isRegionOutdated(impact.report) ? 'outdated' : 'unchanged';
}

/** Listeners and free (not object-linked) sounds, checked against the new geometry. */
export function buildPlacementPoints(): ModelVersionPlacementPoint[] {
  const points: ModelVersionPlacementPoint[] = [];
  for (const r of useReceiversStore.getState().receivers) {
    if (r.position?.length === 3) points.push({ id: `${PLACEMENT_RECEIVER_PREFIX}${r.id}`, position: r.position });
  }
  const { soundConfigs, generatedSounds } = useSoundscapeStore.getState();
  soundConfigs.forEach((config, index) => {
    if (config.entities?.length) return;
    const event = (generatedSounds as Array<{ id: string; prompt_index?: number; position?: number[] }>).find(
      (s) => promptMatchesCard(s.prompt_index, index) && s.position?.length === 3,
    );
    if (event?.position) {
      points.push({
        id: `${PLACEMENT_SOUND_PREFIX}${config.config_id ?? event.id}`,
        position: [event.position[0], event.position[1], event.position[2]],
      });
    }
  });
  return points;
}

/** Split a placement id back into its kind and the receiver / card id. */
export function parsePlacementId(id: string): { kind: 'receiver' | 'sound'; refId: string } | null {
  if (id.startsWith(PLACEMENT_RECEIVER_PREFIX)) return { kind: 'receiver', refId: id.slice(PLACEMENT_RECEIVER_PREFIX.length) };
  if (id.startsWith(PLACEMENT_SOUND_PREFIX)) return { kind: 'sound', refId: id.slice(PLACEMENT_SOUND_PREFIX.length) };
  return null;
}

/** Acoustic-region objects that changed above tolerance, were added or removed. */
export function regionChanges(report: ModelRevisionImpactReport): ModelRevisionObjectImpact[] {
  return report.objects.filter((o) => o.in_region && o.status !== 'below_tolerance');
}

/** True when the region geometry changed above tolerance (results are outdated). */
function isRegionOutdated(report: ModelRevisionImpactReport): boolean {
  const c = report.region_counts;
  return c.changed + c.added + c.removed > 0;
}

/** Last segment of a layer path ("Building/Level 1/Walls" → "Walls"). */
export function layerLabel(path: string | null): string {
  return path?.split(MODEL_LAYER_SEPARATOR).pop() || path || 'No layer';
}

/** Short description of an object change ("moved 0.42 m", "scaled 104 %", "new"…). */
export function describeObjectChange(obj: ModelRevisionObjectImpact): string {
  if (obj.status === 'added') return 'new';
  if (obj.status === 'removed') return 'removed';
  const c = obj.change;
  // The same mesh counts as changed only when the layer move takes it into or out of the region.
  if (!c) return obj.previous_layer ? `moved from layer ${layerLabel(obj.previous_layer)}` : 'changed';
  switch (c.kind) {
    case 'moved':
      return `moved ${c.moved_m.toFixed(2)} m`;
    case 'rotated':
      return c.rotation_deg > 0 ? `rotated ${Math.round(c.rotation_deg)}°` : 'rotated';
    case 'scaled':
      return c.scale ? `scaled ${Math.round(c.scale * 100)} %` : 'scaled';
    default:
      return 'reshaped';
  }
}

/**
 * Material id assigned to an object. Live assignments are keyed by viewer tree /
 * geometry-leaf ids (pass them as `geometryIds`), persisted ones by applicationId.
 */
export function assignedMaterialId(
  obj: ModelRevisionObjectImpact,
  assignments: Map<string, string>,
  geometryIds: string[] = [],
): string | null {
  const keys = [obj.application_id, ...obj.raw_ids, ...geometryIds].filter((k): k is string => !!k);
  for (const [id, materialId] of assignments) {
    const bare = id.includes('#') ? id.slice(0, id.indexOf('#')) : id;
    if (keys.includes(id) || keys.includes(bare)) return materialId;
  }
  return null;
}

/** Relative change, e.g. "+6 %", for region totals. */
export function formatRelativeChange(before: number, after: number): string {
  if (before <= 0) return after > 0 ? 'new' : '0 %';
  const pct = Math.round((after / before - 1) * 100);
  return `${pct > 0 ? '+' : ''}${pct} %`;
}

/** "312 m²"; a deleted geometry leaves no area. */
export function formatArea(area: number | null): string {
  return area === null ? 'not measured' : `${Math.round(area)} m²`;
}
