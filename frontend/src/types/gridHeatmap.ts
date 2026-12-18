/**
 * Grid listeners in a compas_acoustics ray-tracing run: the run maps the points (one EnergyMap) and
 * writes a heatmap per grid; each point's IRs render on demand (backend services/grid_heatmap_service.py,
 * GET /api/pyroomacoustics/grid-heatmap/{sim}/{grid}, POST /api/pyroomacoustics/grid-point-ir).
 */

import type { AcousticPathsPayload } from './acousticPaths';

/** Parameters a heatmap document stores per point (backend GRID_HEATMAP_PARAMETERS); `spl` is the band gain re 1 m. */
type GridDocumentParameter = 'spl' | 't30' | 'edt' | 'c50';

/**
 * Keys of the parameters the heatmap shows (GRID_HEATMAP.PARAMETERS): `spl` is the live SPL in dB(A) of
 * the scene's sounds and `sti` the live STI (lib/acoustics/speech-metrics.ts), the rest the document's.
 */
export type GridHeatmapParameter = GridDocumentParameter | 'sti';

/** One grid of a run, as its results JSON lists it under `grid_heatmaps`. */
export interface GridHeatmapEntry {
  grid_id: string;
  n_points: number;
  n_inside: number;
  source_ids: string[];
  /** 0 = MONO, 1 = FOA. */
  ambisonic_order: number;
}

/** A point's parameters: per band (`bands` of the document) and as single numbers. */
export interface GridPointParameters {
  bands: Record<GridDocumentParameter, Array<number | null>>;
  single: Record<GridDocumentParameter, number | null>;
}

/** A grid's heatmap: every source at 0 dB at 1 m; null for a point outside the room. */
export interface GridHeatmapDocument {
  grid_id: string;
  bands: number[];
  parameters: GridDocumentParameter[];
  point_index: number[];
  points: Array<[number, number, number]>;
  inside: boolean[];
  sources: Array<{ id: string; position: [number, number, number]; points: Array<GridPointParameters | null> }>;
  /** Every source together at 0 dB. */
  all: Array<GridPointParameters | null>;
}

/** POST /api/pyroomacoustics/grid-point-ir: the files at once (`cached`), or the job rendering them. */
export interface GridPointIRResponse {
  cached: boolean;
  ir_files: string[];
  /** The point's own sound paths when cached (the job's result carries them otherwise). */
  paths?: AcousticPathsPayload | null;
  job_id: string | null;
  position: number | null;
  total: number | null;
}

/**
 * A grid's speech transfer (GET /api/pyroomacoustics/grid-speech/{sim}/{grid}, lib/acoustics/grid-speech.ts):
 * each point's noise-free MTF per source, from the heatmap's 4 ms energy bins.
 */
export interface GridSpeechTransfer {
  sourceIds: string[];
  points: number;
  bands: number[];
  modulationFrequencies: number[];
  /** (sources, points, bands, modulation frequencies) in C order; NaN outside the room or for a band without energy. */
  mtf: Float32Array;
}

/** A heatmap document with the grid's speech transfer (null for a run from before it existed). */
export interface GridHeatmapWithSpeech extends GridHeatmapDocument {
  speech: GridSpeechTransfer | null;
}

/** State of a point's on-demand IRs. */
export type GridPointIRState = 'idle' | 'rendering' | 'ready' | 'error';
