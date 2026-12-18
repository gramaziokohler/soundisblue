/**
 * PffdtdSimulationSettings Component
 *
 * Settings UI of the wave-based (PFFDTD, GPU FDTD) simulation card, laid out like the hybrid card's
 * wave part: simulation mode, the assigned materials as chips, the GPU "does not fit" error, then the
 * grid (max frequency and grid spacing, the part of each slider that does not fit the GPU shaded),
 * the IR length (from the room's decay, or set), precision, air absorption and free positioning.
 * The strength-G (SPL) volume is always recorded; the pressure-wave animation is generated on demand.
 *
 * Note: Action button, progress bar, and stop button are handled at the Card level.
 */

'use client';

import {
  PFFDTD,
  PYROOMACOUSTICS_SIMULATION_MODE_MONO,
  PYROOMACOUSTICS_SIMULATION_MODE_FOA,
  PYROOMACOUSTICS_SIMULATION_MODE_NAMES,
} from '@/utils/constants';
import { gpuLimitZone, pffdtdGridSpacing, waveGpuWarning } from '@/lib/acoustics/pffdtd-grid';
import type { PffdtdSimulationConfig } from '@/types/acoustics';
import type { PffdtdSettings } from '@/types/pffdtd';
import { ToggleField } from '@/components/ui/ToggleField';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { CardSelect } from '@/components/ui/CardSelect';
import { HelpText } from '@/components/ui/HelpText';
import { Notice } from '@/components/ui/Notice';
import { AcousticMaterialChips } from './AcousticMaterialChips';
import { PffdtdFreePositioningSettings } from './PffdtdFreePositioningSettings';
import { PffdtdPrecisionToggle } from './PffdtdPrecisionToggle';
import { PffdtdGridSpacingSlider } from './PffdtdGridSpacingSlider';
import { ModifiedMark, useIsFieldModified } from '@/components/ui/ModifiedMark';
import { useAcousticRegionBounds } from '@/hooks/useAcousticRegionBounds';
import { useDirectionalSources } from '@/hooks/useDirectionalSources';
import { usePffdtdGpuLimit } from '@/hooks/usePffdtdGpuLimit';
import { useDocHelp } from '@/hooks/useDocHelp';

/** Doc entry of the card's controls (content/docs/wave.ts). */
const DOC_ID = 'simulation.wave';

interface PffdtdSimulationSettingsProps {
  config: PffdtdSimulationConfig;
  onUpdateConfig: (updates: Partial<PffdtdSimulationConfig>) => void;
}

export function PffdtdSimulationSettings({ config, onUpdateConfig }: PffdtdSimulationSettingsProps) {
  const s = config.settings;
  const disabled = config.isRunning;
  const autoDuration = s.duration === null;
  const docHelp = useDocHelp();
  const help = (key: string) => docHelp(`${DOC_ID}.${key}`);

  const isModified = useIsFieldModified();
  const isSettingModified = (field: keyof PffdtdSettings) => isModified(`settings.${field}`);

  const handleSettingChange = <K extends keyof PffdtdSettings>(field: K, value: PffdtdSettings[K]) => {
    onUpdateConfig({ settings: { ...s, [field]: value } });
  };

  // GPU limit (live available memory, the toggle's precision): memory depends on fmax · PPW only, so
  // each slider's tick is that product over the other slider's value, and past it the track is shaded.
  const { maxProduct, memory } = usePffdtdGpuLimit(s.precision);
  const { bounds } = useAcousticRegionBounds();
  const extents = bounds ? [0, 1, 2].map((i) => bounds.max[i] - bounds.min[i]) as [number, number, number] : null;
  const gpuWarning = waveGpuWarning(extents, pffdtdGridSpacing(s.fmax, s.ppw), s.precision, memory?.available_bytes ?? null);
  const gpuTitle = maxProduct === null ? undefined
    : `GPU max: the grid (${s.precision} precision) does not fit the GPU memory available now in the shaded part`;
  const fmaxGpu = gpuLimitZone(maxProduct === null ? null : maxProduct / s.ppw, PFFDTD.FMAX_MIN, PFFDTD.FMAX_MAX, 'above');
  // Directional sources: the solver runs reciprocally (one run per listener, x4 in FOA)
  // and composes a first-order pattern per octave band; no SPL map / animation then.
  const { directionalCount, listenerCount, runs } = useDirectionalSources();
  const directionalRuns = runs(s.simulation_mode);

  return (
    <div className="card-stack">
      <div>
        <label className="text-xxs card-label text-secondary-hover">
          <HelpText help={help('simulation_mode')}>Simulation Mode</HelpText>{isSettingModified('simulation_mode') && <ModifiedMark />}
        </label>
        <CardSelect
          value={s.simulation_mode}
          onChange={(v) => handleSettingChange('simulation_mode', v)}
          disabled={disabled}
          options={[
            {
              value: PYROOMACOUSTICS_SIMULATION_MODE_MONO,
              label: PYROOMACOUSTICS_SIMULATION_MODE_NAMES[PYROOMACOUSTICS_SIMULATION_MODE_MONO],
            },
            {
              value: PYROOMACOUSTICS_SIMULATION_MODE_FOA,
              label: PYROOMACOUSTICS_SIMULATION_MODE_NAMES[PYROOMACOUSTICS_SIMULATION_MODE_FOA],
            },
          ]}
        />
      </div>

      <AcousticMaterialChips modified={isModified('materials')} />

      {gpuWarning && <Notice type="error" message={gpuWarning} />}

      {directionalCount > 0 && (
        <Notice
          type={directionalRuns > PFFDTD.DIRECTIONAL_MAX_RUNS ? 'error' : 'info'}
          message={
            `${directionalCount} directional source${directionalCount === 1 ? '' : 's'}: ${directionalRuns} GPU run${directionalRuns === 1 ? '' : 's'} ` +
            `(one per listener${s.simulation_mode === PYROOMACOUSTICS_SIMULATION_MODE_FOA ? ', ×4 for FOA' : ''}, ${listenerCount} listener${listenerCount === 1 ? '' : 's'}); ` +
            `first-order pattern per octave band; no SPL map or wave animation.` +
            (directionalRuns > PFFDTD.DIRECTIONAL_MAX_RUNS ? ` Limit is ${PFFDTD.DIRECTIONAL_MAX_RUNS} runs.` : '')
          }
        />
      )}

      {/* The solver's settings, grouped as on the hybrid card */}
      <div className="card-stack--md">
        <span className="text-xxs text-secondary-hover">Simulation settings</span>
        {/* Grid: max frequency and spacing h (stored as points per wavelength at fmax) */}
        <RangeSlider
          label="Max frequency"
          help={help('fmax')}
          unit="Hz"
          modified={isSettingModified('fmax')}
          value={s.fmax}
          min={PFFDTD.FMAX_MIN}
          max={PFFDTD.FMAX_MAX}
          step={PFFDTD.FMAX_STEP}
          onChange={(v) => handleSettingChange('fmax', v)}
          disabled={disabled}
          defaultValue={PFFDTD.DEFAULT_FMAX}
          markers={fmaxGpu.markers}
          shadedRange={fmaxGpu.shadedRange}
          sliderTitle={gpuTitle}
        />
        <PffdtdGridSpacingSlider
          fmax={s.fmax}
          ppw={s.ppw}
          precision={s.precision}
          onChange={(v) => handleSettingChange('ppw', v)}
          disabled={disabled}
          modified={isSettingModified('ppw')}
          gpuMaxPpw={maxProduct === null ? null : maxProduct / s.fmax}
          title={gpuTitle}
        />

        <ToggleField
          checked={autoDuration}
          onChange={(on) => handleSettingChange('duration', on ? null : PFFDTD.DEFAULT_DURATION)}
          label="Length from the room's decay"
          help={help('duration')}
          modified={isSettingModified('duration')}
          disabled={disabled}
        />
        {!autoDuration && (
          <RangeSlider
            label="IR length"
            help={help('duration')}
            unit="s"
            value={s.duration ?? PFFDTD.DEFAULT_DURATION}
            min={PFFDTD.DURATION_MIN}
            max={PFFDTD.DURATION_MAX}
            step={PFFDTD.DURATION_STEP}
            onChange={(v) => handleSettingChange('duration', v)}
            disabled={disabled}
            defaultValue={PFFDTD.DEFAULT_DURATION}
          />
        )}

        <PffdtdPrecisionToggle
          precision={s.precision}
          onChange={(v) => handleSettingChange('precision', v)}
          disabled={disabled}
          modified={isSettingModified('precision')}
        />

        <ToggleField
          checked={s.air_absorption}
          onChange={(checked) => handleSettingChange('air_absorption', checked)}
          label="Air absorption"
          help={help('air_absorption')}
          modified={isSettingModified('air_absorption')}
          disabled={disabled}
        />

        <PffdtdFreePositioningSettings
          settings={s}
          disabled={disabled}
          isSettingModified={isSettingModified}
          onChange={handleSettingChange}
        />
      </div>
    </div>
  );
}
