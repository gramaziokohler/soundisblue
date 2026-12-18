/**
 * Grid listeners of a compas_acoustics ray-tracing run — pure helpers for the card's heatmap.
 *
 * The run's heatmap holds, per grid point and source, the parameters with every source at 0 dB at
 * 1 m (backend services/grid_heatmap_service.py), and its speech transfer the points' MTF per source
 * (speech.bin). SPL (dB(A)) and STI follow the sound cards live: each point is a listener of
 * lib/acoustics/speech-metrics.ts, its band gains the document's `bands.spl` rows and its MTF the
 * speech transfer's. The other parameters do not depend on a source's level, but do on the mix:
 * "all sources" reads the run's own combination of every source at 0 dB.
 */

import { GRID_HEATMAP, SIMULATION_POSITION_MATCH_THRESHOLD } from '@/utils/constants';
import { isDirectionalSourceKey } from '@/utils/positionKey';
import type { AcousticParameters, IRImportResult } from '@/utils/acousticMetrics';
import type { BandMetrics } from '@/lib/acoustics/band-metrics';
import type { AcousticPathsPayload } from '@/types/acousticPaths';
import type { SourceReceiverIRMapping } from '@/types/audio';
import { gridPointOf } from '@/utils/gridListenerPoints';
import { listenerMetricsAt, type ListenerScene } from '@/lib/acoustics/speech-metrics';
import type { SpeechTransfer } from '@/types/audio';
import type { GridHeatmapDocument, GridHeatmapEntry, GridHeatmapParameter, GridHeatmapWithSpeech, GridPointParameters } from '@/types/gridHeatmap';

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

function valueOf(point: GridPointParameters | null | undefined, parameter: Exclude<GridHeatmapParameter, 'sti'>, band: GridHeatmapBand): number | null {
  if (!point) return null;
  if (band === GRID_HEATMAP.BROADBAND) {
    return point.single[parameter] ?? null;
  }
  return point.bands[parameter]?.[band] ?? null;
}

/**
 * Point `p`'s pair with source `sourceId` as speech-metrics reads it: the document's band gains re 1 m
 * (`bands.spl`) and the speech transfer's MTF (no rows for a run from before it existed). Null for a
 * source the document does not hold or a point it has no value for.
 */
function gridPointPair(doc: GridHeatmapWithSpeech, sourceId: string, p: number): SpeechTransfer | null {
  const gains = doc.sources.find((s) => s.id === sourceId)?.points[p]?.bands.spl;
  if (!gains) return null;
  const speech = doc.speech;
  const s = speech ? speech.sourceIds.indexOf(sourceId) : -1;
  if (!speech || s < 0) return { bands: doc.bands, mtf: [], gain_db: gains };
  const nBands = speech.bands.length;
  const nModulations = speech.modulationFrequencies.length;
  const mtf = speech.bands.map((_, k) => {
    const start = ((s * speech.points + p) * nBands + k) * nModulations;
    const row = Array.from(speech.mtf.subarray(start, start + nModulations));
    return row.every(Number.isFinite) ? row : null;
  });
  return { bands: doc.bands, mtf, gain_db: gains };
}

/**
 * Every point's value of `parameter` in `band`, for one source (its id) or all of them
 * (`GRID_HEATMAP.ALL_SOURCES`). SPL and STI are the live values of `scene` (the active scene's
 * sounds, speech-metrics): SPL in dB(A) (a band: its A-weighted part), of the sounds at the chosen
 * source; STI of the talkers at it (every sound still masks), none without the speech transfer.
 * Null outside the room, and where no audible sound (talker) reaches.
 */
export function gridHeatmapValues(
  doc: GridHeatmapWithSpeech,
  parameter: GridHeatmapParameter,
  band: GridHeatmapBand,
  source: string,
  scene: ListenerScene | null,
): Array<number | null> {
  const all = source === GRID_HEATMAP.ALL_SOURCES;
  if (parameter === 'spl' || parameter === 'sti') {
    if (!scene || (parameter === 'sti' && !doc.speech)) return doc.points.map(() => null);
    return doc.points.map((_, p) => {
      if (!doc.inside[p]) return null;
      const metrics = listenerMetricsAt(scene, (id) => gridPointPair(doc, id, p), all ? {} : { sourceId: source });
      if (parameter === 'sti') return metrics.sti;
      const value = band === GRID_HEATMAP.BROADBAND ? metrics.spl : metrics.splBands?.[band] ?? null;
      return value !== null && Number.isFinite(value) ? value : null;
    });
  }
  const rows = all ? doc.all : doc.sources.find((s) => s.id === source)?.points ?? [];
  return doc.points.map((_, p) => (doc.inside[p] ? valueOf(rows[p], parameter, band) : null));
}

/** The finite range of `values`, or null when none is finite. */
export function valueRange(values: ReadonlyArray<number | null>): { min: number; max: number } | null {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return finite.length ? { min: Math.min(...finite), max: Math.max(...finite) } : null;
}

/** Label, unit and shown decimals of a parameter (GRID_HEATMAP.PARAMETERS). */
export function gridParameterMeta(key: GridHeatmapParameter): { label: string; unit: string; digits: number } {
  const meta = GRID_HEATMAP.PARAMETERS.find((p) => p.key === key);
  return meta ? { label: meta.label, unit: meta.unit, digits: meta.digits } : { label: key, unit: '', digits: GRID_HEATMAP.PARAMETERS[0].digits };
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
  const single = (key: 't30' | 'edt' | 'c50') => mean(points.map((p) => p.single[key]));
  const band = (key: 't30' | 'edt' | 'c50') => first.bands.map((_, b) => mean(points.map((p) => p.bands[key]?.[b])));
  return {
    params: { t30: single('t30'), edt: single('edt'), c50: single('c50') },
    bands: {
      frequencies: first.bands,
      values: { T30: band('t30'), EDT: band('edt'), C50: band('c50') },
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
