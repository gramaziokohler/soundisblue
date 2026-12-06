/**
 * PffdtdSimulationSettings Component
 *
 * Settings UI of the wave-based (PFFDTD, GPU FDTD) simulation card: output
 * mode, grid (max frequency and grid spacing), IR length, air
 * absorption. The strength-G (SPL) volume is always recorded everywhere; the
 * pressure-wave animation is generated on demand from the results. Shows the live grid spacing and the solver's limits (band limit,
 * staircased oblique walls, seed clearance).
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
import { gpuMaxMarker, pffdtdGridSpacing, pffdtdSeedClearance } from '@/lib/acoustics/pffdtd-grid';
import type { PffdtdSimulationConfig } from '@/types/acoustics';
import type { PffdtdSettings } from '@/types/pffdtd';
import { ToggleField } from '@/components/ui/ToggleField';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { CardSelect } from '@/components/ui/CardSelect';
import { Notice } from '@/components/ui/Notice';
import { AcousticMaterialsSummary } from './AcousticMaterialsSummary';
import { PffdtdFreePositioningSettings } from './PffdtdFreePositioningSettings';
import { PffdtdPrecisionToggle } from './PffdtdPrecisionToggle';
import { PffdtdGridEstimate } from './PffdtdGridEstimate';
import { PffdtdGridSpacingSlider } from './PffdtdGridSpacingSlider';
import { ModifiedMark, useIsFieldModified } from '@/components/ui/ModifiedMark';
import { useDirectionalSources } from '@/hooks/useDirectionalSources';
import { usePffdtdGpuLimit } from '@/hooks/usePffdtdGpuLimit';
import { useHybridRoomEstimate } from '@/hooks/useHybridRoomEstimate';

interface PffdtdSimulationSettingsProps {
  config: PffdtdSimulationConfig;
  onUpdateConfig: (updates: Partial<PffdtdSimulationConfig>) => void;
}

const cm = (m: number) => `${(m * 100).toFixed(m < 0.1 ? 1 : 0)} cm`;

export function PffdtdSimulationSettings({ config, onUpdateConfig }: PffdtdSimulationSettingsProps) {
  const s = config.settings;
  const disabled = config.isRunning;

  const isModified = useIsFieldModified();
  const isSettingModified = (field: keyof PffdtdSettings) => isModified(`settings.${field}`);

  const handleSettingChange = <K extends keyof PffdtdSettings>(field: K, value: PffdtdSettings[K]) => {
    onUpdateConfig({ settings: { ...s, [field]: value } });
  };

  const h = pffdtdGridSpacing(s.fmax, s.ppw);
  const clearance = pffdtdSeedClearance(s.fmax, s.ppw);
  // GPU limit (live available memory, the toggle's precision): memory depends on fmax · PPW only, so
  // each slider's tick is that product over the other slider's value.
  const { maxProduct } = usePffdtdGpuLimit(s.precision);
  const gpuTitle = maxProduct === null ? undefined
    : `GPU max: the grid (${s.precision} precision) stops fitting the GPU memory available now past this tick`;
  // Directional sources: the solver runs reciprocally (one run per listener, x4 in FOA)
  // and composes a first-order pattern per octave band; no SPL map / animation then.
  const { directionalCount, listenerCount, runs } = useDirectionalSources();
  const directionalRuns = runs(s.simulation_mode);
  // Recommended IR length: the room's decay (Eyring, low-frequency absorption) on the slider's steps.
  // A shorter response cuts the tail and leaves too little decay for T30.
  const { estimate } = useHybridRoomEstimate();
  const recommendedDuration = estimate
    ? Math.min(PFFDTD.DURATION_MAX, Math.max(PFFDTD.DURATION_MIN, Math.ceil(estimate.rt60 / PFFDTD.DURATION_STEP) * PFFDTD.DURATION_STEP))
    : null;

  return (
    <div className="card-stack">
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
      <div>
        <label className="text-xxs card-label text-secondary-hover">
          Simulation Mode{isSettingModified('simulation_mode') && <ModifiedMark />}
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

      {/* Grid: max frequency and spacing h (stored as points per wavelength at fmax) */}
      <div className="card-stack--tight">
        <RangeSlider
          label="Max frequency"
          unit="Hz"
          modified={isSettingModified('fmax')}
          value={s.fmax}
          min={PFFDTD.FMAX_MIN}
          max={PFFDTD.FMAX_MAX}
          step={PFFDTD.FMAX_STEP}
          onChange={(v) => handleSettingChange('fmax', v)}
          disabled={disabled}
          defaultValue={PFFDTD.DEFAULT_FMAX}
          markers={gpuMaxMarker(maxProduct === null ? null : maxProduct / s.ppw, PFFDTD.FMAX_MIN, PFFDTD.FMAX_MAX)}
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
        <span className="text-xxs text-secondary-hover">
          Sources and listeners need {cm(clearance)} of clearance from any surface
        </span>
      </div>

      <PffdtdPrecisionToggle
        precision={s.precision}
        gridSpacing={h}
        onChange={(v) => handleSettingChange('precision', v)}
        disabled={disabled}
        modified={isSettingModified('precision')}
      />
      <PffdtdGridEstimate gridSpacing={h} precision={s.precision} duration={s.duration} />

      <RangeSlider
        label="IR duration"
        unit="s"
        modified={isSettingModified('duration')}
        value={s.duration}
        min={PFFDTD.DURATION_MIN}
        max={PFFDTD.DURATION_MAX}
        step={PFFDTD.DURATION_STEP}
        onChange={(v) => handleSettingChange('duration', v)}
        disabled={disabled}
        defaultValue={recommendedDuration ?? PFFDTD.DEFAULT_DURATION}
        markers={recommendedDuration === null ? undefined : [{ value: recommendedDuration, label: 'room decay', tone: 'primary' }]}
        sliderTitle={estimate
          ? `Recommended: at least the room's decay, about ${estimate.rt60.toFixed(1)} s (Eyring estimate from the acoustic region and the low-frequency absorption of its materials). Double-click to set it.`
          : undefined}
      />
      {recommendedDuration !== null && s.duration < recommendedDuration - PFFDTD.DURATION_STEP / 2 && (
        <span className="text-xxs text-warning">
          Shorter than the room&apos;s estimated decay ({estimate?.rt60.toFixed(1)} s, a rough estimate): the tail may be cut and T30 unreliable.
        </span>
      )}

      <ToggleField
        checked={s.air_absorption}
        onChange={(checked) => handleSettingChange('air_absorption', checked)}
        label="Air absorption"
        modified={isSettingModified('air_absorption')}
        disabled={disabled}
      />

      <PffdtdFreePositioningSettings
        settings={s}
        disabled={disabled}
        isSettingModified={isSettingModified}
        onChange={handleSettingChange}
      />

      <AcousticMaterialsSummary modified={isModified('materials')} />

    </div>
  );
}
