/** Builds the label and value rows that summarize a simulation's engine settings for display. */

import type { SettingsRow } from '@/components/ui/SettingsSummary';
import type { EngineSimulationConfig, GeometricEngineSettings } from '@/types/acoustics';
import { engineSummaryRows } from '@/lib/acoustics/geometric-engine';
import { GA_ENGINE } from '@/utils/constants';
import { formatGridSpacing } from '@/lib/acoustics/pffdtd-grid';

/** Geometric (image sources + rays) part: its main fields, always shown. */
interface GeometricMainSettings extends GeometricEngineSettings {
  simulation_mode: string;
  max_order: number;
  ray_tracing: boolean;
  n_rays: number;
  air_absorption: boolean;
}

const yesNo = (on: boolean): string => (on ? 'Yes' : 'No');

function geometricRows(s: GeometricMainSettings): SettingsRow[] {
  const diffraction = s.diffraction ?? GA_ENGINE.DIFFRACTION_OFF;
  return [
    { label: 'Image-source order', value: String(s.max_order) },
    { label: 'Air absorption', value: yesNo(s.air_absorption) },
    { label: 'Ray tracing', value: s.ray_tracing ? `${s.n_rays.toLocaleString()} rays` : 'No' },
    {
      label: 'Edge diffraction',
      value: diffraction === GA_ENGINE.DIFFRACTION_OFF ? 'Off' : GA_ENGINE.DIFFRACTION_NAMES[diffraction] ?? diffraction,
    },
    // Reverb tail + the "Additional settings" (engine, slopes, air, seed): only when not default.
    ...engineSummaryRows(s).filter((row) => row.label !== 'Edge Diffraction'),
  ];
}

/**
 * Read-only "Simulation settings" recap of a generated engine simulation card
 * (share view): how long it took, then the settings it was run with. Like the
 * wave-based card, the main fields are always listed; the geometric
 * "Additional settings" only when they differ from their default.
 *
 * Usage:
 * ```ts
 * const rows = getSimulationSettingsRows(config, solveTimeSeconds !== null ? formatElapsed(solveTimeSeconds) : null);
 * ```
 */
export function getSimulationSettingsRows(config: EngineSimulationConfig, solvedIn: string | null): SettingsRow[] {
  const rows: SettingsRow[] = solvedIn ? [{ label: 'Solved in', value: solvedIn }] : [];

  if (config.type === 'pyroomacoustics') {
    rows.push(...geometricRows(config.settings));
  } else if (config.type === 'pffdtd') {
    const s = config.settings;
    rows.push(
      { label: 'Max frequency', value: `${s.fmax} Hz` },
      { label: 'Grid spacing', value: formatGridSpacing(s.fmax, s.ppw) },
      { label: 'IR length', value: s.duration === null ? 'From the decay' : `${s.duration} s` },
      { label: 'Precision', value: s.precision === 'single' ? 'Single' : 'Double' },
      { label: 'Air absorption', value: yesNo(s.air_absorption) },
    );
  } else {
    const s = config.settings;
    if (s.parts === 'wave' || s.parts === 'rays') {
      rows.push({ label: 'Parts', value: s.parts === 'wave' ? 'Wave-based only' : 'Ray tracing only' });
    }
    rows.push(
      {
        label: s.parts === 'wave' ? 'Wave up to' : 'Crossover',
        value: config.hybridInfo
          ? `${Math.round(config.hybridInfo.crossover_hz)} Hz`
          : s.crossover_mode === 'manual'
            ? `${s.crossover_hz} Hz`
            : `${s.crossover_factor === 1 ? '' : `${s.crossover_factor} × `}Schroeder frequency`,
      },
      { label: 'Points per wavelength', value: String(s.ppw) },
      { label: 'Wave IR length', value: s.duration === null ? 'From the decay' : `${s.duration} s` },
      { label: 'Wave precision', value: s.precision === 'single' ? 'Single' : 'Double' },
      ...geometricRows(s),
    );
  }
  return rows;
}
