/**
 * Grid listeners of a compas_acoustics ray-tracing run — pure helpers for the card's heatmap.
 *
 * The run's heatmap holds, per grid point and source, the parameters with every source at 0 dB at
 * 1 m (backend services/grid_heatmap_service.py). The level follows the sound cards live: each
 * source is raised by its level (lib/acoustics/source-levels.ts) and the sources add in energy. The other parameters do not depend on a source's level, but
 * do on the mix: "all sources" reads the run's own combination of every source at 0 dB.
 */

import { GRID_HEATMAP, SIMULATION_POSITION_MATCH_THRESHOLD } from '@/utils/constants';
import { isDirectionalSourceKey } from '@/utils/positionKey';
import type { AcousticParameters, IRImportResult } from '@/utils/acousticMetrics';
import type { BandMetrics } from '@/lib/acoustics/band-metrics';
import type { AcousticPathsPayload } from '@/types/acousticPaths';
import type { SourceReceiverIRMapping } from '@/types/audio';
import { gridPointOf } from '@/utils/gridListenerPoints';
import type { GridHeatmapDocument, GridHeatmapEntry, GridHeatmapParameter, GridPointParameters } from '@/types/gridHeatmap';

const LEVEL_PARAMETERS: ReadonlySet<GridHeatmapParameter> = new Set(['spl']);

/** No IRs imported: a run whose listeners are all grid points completes with an empty mapping. */
export const EMPTY_IR_IMPORT: IRImportResult = {
  importedCount: 0,
  totalCount: 0,
  importedIRIds: [],
  importedIRMetadataList: [],
  sourceReceiverMapping: {},
};

/** The grids a finished job's result (or a results JSON) mapped; empty for any other run. */
export function gridHeatmapsOf(result: unknown): GridHeatmapEntry[] {
  const grids = (result as { grid_heatmaps?: unknown } | null | undefined)?.grid_heatmaps;
  return Array.isArray(grids) ? (grids as GridHeatmapEntry[]) : [];
}

/** Band choice: the single number (`GRID_HEATMAP.BROADBAND`) or an index into the document's bands. */
export type GridHeatmapBand = typeof GRID_HEATMAP.BROADBAND | number;

function valueOf(point: GridPointParameters | null | undefined, parameter: GridHeatmapParameter, band: GridHeatmapBand): number | null {
  if (!point) return null;
  if (band === GRID_HEATMAP.BROADBAND) {
    return point.single[parameter] ?? null;
  }
  return point.bands[parameter]?.[band] ?? null;
}

/**
 * Every point's value of `parameter` in `band`, for one source (its id) or all of them
 * (`GRID_HEATMAP.ALL_SOURCES`). With `levels` (dB re 1 m per source id; null = silent), the level
 * follows the sound cards; without, every source is at 0 dB. Null outside the room, and for a
 * level no audible source reaches.
 */
export function gridHeatmapValues(
  doc: GridHeatmapDocument,
  parameter: GridHeatmapParameter,
  band: GridHeatmapBand,
  source: string,
  levels: Readonly<Record<string, number | null | undefined>> | null,
): Array<number | null> {
  const all = source === GRID_HEATMAP.ALL_SOURCES;
  const chosen = all ? doc.sources : doc.sources.filter((s) => s.id === source);
  if (LEVEL_PARAMETERS.has(parameter) && levels) {
    return doc.points.map((_, p) => {
      if (!doc.inside[p]) return null;
      let energy = 0;
      for (const s of chosen) {
        const level = levels[s.id];
        const v = valueOf(s.points[p], parameter, band);
        if (typeof level === 'number' && v !== null) energy += 10 ** ((v + level) / 10);
      }
      return energy > 0 ? 10 * Math.log10(energy) : null;
    });
  }
  const rows = all ? doc.all : chosen[0]?.points ?? [];
  return doc.points.map((_, p) => (doc.inside[p] ? valueOf(rows[p], parameter, band) : null));
}

/** The finite range of `values`, or null when none is finite. */
export function valueRange(values: ReadonlyArray<number | null>): { min: number; max: number } | null {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return finite.length ? { min: Math.min(...finite), max: Math.max(...finite) } : null;
}

/** Label and unit of a parameter (GRID_HEATMAP.PARAMETERS). */
export function gridParameterMeta(key: GridHeatmapParameter): { label: string; unit: string } {
  const meta = GRID_HEATMAP.PARAMETERS.find((p) => p.key === key);
  return meta ? { label: meta.label, unit: meta.unit } : { label: key, unit: '' };
}

/**
 * The run's sound paths with a grid point's own added (its listener and paths appended, sources
 * matched by id), so hovering or selecting the point's IRs draws them like any pair's.
 */
export function withPointPaths(run: AcousticPathsPayload | null, point: AcousticPathsPayload | null): AcousticPathsPayload | null {
  if (!point) return run;
  if (!run) return point;
  const sources = [...run.sources];
  const sourceIndex = point.sources.map((s) => {
    const found = sources.findIndex((t) => t.id === s.id);
    if (found >= 0) return found;
    sources.push(s);
    return sources.length - 1;
  });
  const receivers = [...run.receivers];
  const receiverIndex = point.receivers.map((r) => {
    const found = receivers.findIndex((t) => t.id === r.id);
    if (found >= 0) return found;
    receivers.push(r);
    return receivers.length - 1;
  });
  const moved = <P extends { s: number; r: number }>(paths: P[] | undefined): P[] =>
    (paths ?? []).map((p) => ({ ...p, s: sourceIndex[p.s], r: receiverIndex[p.r] }));
  const reflections = run.reflections || point.reflections
    ? {
      max_order: Math.max(run.reflections?.max_order ?? 0, point.reflections?.max_order ?? 0),
      paths: [...(run.reflections?.paths ?? []), ...moved(point.reflections?.paths)],
    }
    : undefined;
  return { ...run, sources, receivers, reflections, notes: [...run.notes, ...point.notes.filter((n) => !run.notes.includes(n))] };
}

/**
 * Whether activating `pointId` should keep the IRs being heard until its own arrive: the point belongs to a
 * grid a run maps (`onDemandGrids`, per card), and the mapping holds no IR for it yet.
 */
export function isPendingGridPoint(
  pointId: string,
  onDemandGrids: Readonly<Record<string, readonly string[]>>,
  mapping: SourceReceiverIRMapping | null | undefined,
): boolean {
  const point = gridPointOf(pointId);
  if (!point || !Object.values(onDemandGrids).some((ids) => ids.includes(point.gridId))) return false;
  return !Object.values(mapping ?? {}).some((receivers) => !!receivers?.[pointId]);
}

/**
 * The run's metrics averaged over every grid point inside the room (all sources together, as the run
 * mapped them): the mean single numbers and band rows, null without any point. What the card shows for a
 * grid run; the on-demand IRs are not analysed.
 */
export function gridAverageMetrics(docs: readonly GridHeatmapDocument[]): { params: AcousticParameters; bands: BandMetrics } | null {
  const points = docs.flatMap((doc) => doc.all.filter((p, i): p is GridPointParameters => !!p && doc.inside[i]));
  const first = docs[0];
  if (!first || points.length === 0) return null;
  const mean = (values: Array<number | null | undefined>): number | null => {
    const finite = values.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    return finite.length ? finite.reduce((a, b) => a + b, 0) / finite.length : null;
  };
  const single = (key: GridHeatmapParameter) => mean(points.map((p) => p.single[key]));
  const band = (key: GridHeatmapParameter) => first.bands.map((_, b) => mean(points.map((p) => p.bands[key]?.[b])));
  return {
    params: { t30: single('t30'), edt: single('edt'), c50: single('c50'), sti: null },
    bands: {
      frequencies: first.bands,
      values: { T30: band('t30'), EDT: band('edt'), C50: band('c50'), STI: first.bands.map(() => null) },
      unreliableT30: first.bands.map(() => false),
      pairs: points.length,
    },
  };
}

/**
 * The sounds of the active scene each simulated source stands for, by position (a simulation card is tied
 * to positions in space, not to the sounds or scene it was run with): every sound goes to the source it
 * sits at (within SIMULATION_POSITION_MATCH_THRESHOLD), as the audio engine resolves its IR
 * (AudioOrchestrator.resolveSimSourcePosKey): its own simulated row while still there, else the nearest
 * omni source, else the nearest directional one.
 */
export function soundsAtSources(
  sources: Readonly<Record<string, readonly number[]>>,
  sounds: ReadonlyArray<{ id: string; position: readonly number[] }>,
  ownKeys: Readonly<Record<string, string>> = {},
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  for (const sound of sounds) {
    const own = ownKeys[sound.id];
    let key: string | undefined = own && sources[own] && distance(sound.position, sources[own]) <= SIMULATION_POSITION_MATCH_THRESHOLD ? own : undefined;
    if (!key) {
      const best = { omni: { key: '', d: Infinity }, directional: { key: '', d: Infinity } };
      for (const [posKey, coord] of Object.entries(sources)) {
        const d = distance(sound.position, coord);
        const slot = isDirectionalSourceKey(posKey) ? best.directional : best.omni;
        if (d < slot.d) { slot.d = d; slot.key = posKey; }
      }
      key = [best.omni, best.directional].find((slot) => slot.key && slot.d <= SIMULATION_POSITION_MATCH_THRESHOLD)?.key;
    }
    if (key) (out[key] ??= []).push(sound.id);
  }
  return out;
}
