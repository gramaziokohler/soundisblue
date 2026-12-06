/**
 * Default value of each documented parameter, read from the app's own constants so a doc page can
 * never drift from the controls. Keyed by parameter id (`simulation.wave.fmax`). A default with no
 * single constant behind it (the hybrid crossover, the IR length from the room's decay) is left out.
 */

import {
  GA_ENGINE,
  HYBRID,
  IMPULSE_RESPONSE,
  PFFDTD,
  PYROOMACOUSTICS_DEFAULT_AIR_ABSORPTION,
  PYROOMACOUSTICS_DEFAULT_MAX_ORDER,
  PYROOMACOUSTICS_DEFAULT_PARALLEL,
  PYROOMACOUSTICS_DEFAULT_RAY_TRACING,
  PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS,
  PYROOMACOUSTICS_SIMULATION_MODE_NAMES,
  RESONANCE_AUDIO,
} from '@/utils/constants';
import { docParamId } from './index';
import { hybrid } from './hybrid';
import { importIrs } from './import-irs';
import { rayTracing } from './ray-tracing';
import { shoebox } from './shoebox';
import { wave } from './wave';

const NARROW_NO_BREAK_SPACE = String.fromCodePoint(0x202f);

/** Thousands are grouped with a narrow space: 10 000. */
const grouped = (n: number): string => n.toLocaleString('en-US').replace(/,/g, NARROW_NO_BREAK_SPACE);
const onOff = (on: boolean): string => (on ? 'On' : 'Off');
const capitalised = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

const ROOM = RESONANCE_AUDIO.DEFAULT_ROOM_DIMENSIONS;

export const docParamDefaults: Readonly<Record<string, string>> = {
  // Ray tracing
  [docParamId(rayTracing, 'simulation_mode')]: PYROOMACOUSTICS_SIMULATION_MODE_NAMES[PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE],
  [docParamId(rayTracing, 'max_order')]: String(PYROOMACOUSTICS_DEFAULT_MAX_ORDER),
  [docParamId(rayTracing, 'air_absorption')]: onOff(PYROOMACOUSTICS_DEFAULT_AIR_ABSORPTION),
  [docParamId(rayTracing, 'ray_tracing')]: onOff(PYROOMACOUSTICS_DEFAULT_RAY_TRACING),
  [docParamId(rayTracing, 'n_rays')]: grouped(PYROOMACOUSTICS_RAY_TRACING_N_RAYS),
  [docParamId(rayTracing, 'parallel')]: onOff(PYROOMACOUSTICS_DEFAULT_PARALLEL),
  [docParamId(rayTracing, 'diffraction')]: GA_ENGINE.DIFFRACTION_NAMES[GA_ENGINE.DIFFRACTION_OFF],
  [docParamId(rayTracing, 'tail')]: GA_ENGINE.TAIL_NAMES[GA_ENGINE.TAIL_DEFAULT],
  [docParamId(rayTracing, 'engine')]: GA_ENGINE.NAMES[GA_ENGINE.AUTO],
  [docParamId(rayTracing, 'paths_max_order')]: String(GA_ENGINE.PATHS_MAX_ORDER_DEFAULT),
  [docParamId(rayTracing, 'air_humidity')]: String(GA_ENGINE.AIR_HUMIDITY_DEFAULT),
  [docParamId(rayTracing, 'ray_energy_threshold_db')]: String(GA_ENGINE.RAY_ENERGY_THRESHOLD_DB_DEFAULT),
  [docParamId(rayTracing, 'seed')]: String(GA_ENGINE.SEED_DEFAULT),

  // Wave
  [docParamId(wave, 'simulation_mode')]: PYROOMACOUSTICS_SIMULATION_MODE_NAMES[PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE],
  [docParamId(wave, 'fmax')]: grouped(PFFDTD.DEFAULT_FMAX),
  [docParamId(wave, 'ppw')]: `${PFFDTD.DEFAULT_PPW} points per wavelength`,
  [docParamId(wave, 'precision')]: capitalised(PFFDTD.DEFAULT_PRECISION),
  [docParamId(wave, 'air_absorption')]: onOff(PFFDTD.DEFAULT_AIR_ABSORPTION),
  [docParamId(wave, 'free_mode')]: capitalised(PFFDTD.DEFAULT_FREE_MODE),
  [docParamId(wave, 'free_grid_spacing')]: String(PFFDTD.FREE_GRID_SPACING_DEFAULT),

  // Hybrid
  [docParamId(hybrid, 'simulation_mode')]: PYROOMACOUSTICS_SIMULATION_MODE_NAMES[PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE],
  [docParamId(hybrid, 'parts')]: capitalised(HYBRID.PARTS_DEFAULT),
  [docParamId(hybrid, 'crossover_mode')]: HYBRID.CROSSOVER_MODE_DEFAULT === 'schroeder' ? 'Schroeder frequency' : 'Manual',
  [docParamId(hybrid, 'crossover_factor')]: String(HYBRID.CROSSOVER_FACTOR_DEFAULT),

  // Shoebox
  [docParamId(shoebox, 'size')]: `${ROOM.width} × ${ROOM.depth} × ${ROOM.height}`,

  // Import IRs
  [docParamId(importIrs, 'irGain')]: String(IMPULSE_RESPONSE.GAIN_OFFSET_DEFAULT),
};
