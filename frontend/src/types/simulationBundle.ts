/**
 * Simulation bundles exported by compas_acoustics and the result of their import job (backend `SimulationBundle`,
 * `SimulationImportResult` in models/schemas.py; format: docs/plans/2026-12-15-simulation-exchange.md).
 * In an import result every position is in metres, Z up: the frame of the model and of the scene.
 */

import type { SoundscapeIRMetadata } from './soundscape';

export interface SimulationBundleMaterial {
  name: string;
  /** Per band of `frequency_bands`. */
  absorption: number[];
  /** Per band, or empty. */
  scattering: number[];
  transmission: number[];
}

export interface SimulationBundleObject {
  id: string;
  name: string;
  /** Layer or group in the authoring tool. */
  group: string | null;
  role: string;
  material: string | null;
  /** Id of the object in the authoring tool (from Grasshopper the Rhino object id). */
  external_id: string | null;
}

interface SimulationBundlePoint {
  id: string;
  name: string;
  position: [number, number, number];
}

interface SimulationBundleResponse {
  source_id: string;
  receiver_id: string;
  file: string;
  channels: number;
  sample_rate: number;
  format: 'mono' | 'binaural' | 'ambisonic';
  ambisonic_order: number | null;
  channel_order: string | null;
  normalization: string | null;
  /** The WAV is peak-normalized: its samples times this are the simulated level (applied by the import). */
  gain_to_raw: number | null;
}

export interface SimulationBundle {
  format: string;
  version: number;
  generator: { name: string; version: string };
  name: string;
  created: string;
  length_unit: string;
  up_axis: string;
  /** Null when the scene was exported without a simulation (`responses` empty, `settings` empty). */
  method: 'mono' | 'ambisonics' | 'binaural' | null;
  /** The responses' generation metadata (names the method and the level scale). */
  settings: Record<string, unknown>;
  sampling_rate: number;
  frequency_bands: number[];
  materials: SimulationBundleMaterial[];
  objects: SimulationBundleObject[];
  sources: SimulationBundlePoint[];
  receivers: SimulationBundlePoint[];
  responses: SimulationBundleResponse[];
}

/** One imported response: its IR in the project's IR folder, with the metrics measured on import. */
interface SimulationImportPair {
  source_id: string;
  receiver_id: string;
  ir: SoundscapeIRMetadata;
}

/** Result of a `simulation_import` job. `import_id` (the upload id) names the card it becomes. */
export interface SimulationImportResult {
  status: 'imported';
  project_id: string;
  import_id: string;
  file_name: string;
  bundle: SimulationBundle;
  irs: SimulationImportPair[];
  warnings: string[];
}
