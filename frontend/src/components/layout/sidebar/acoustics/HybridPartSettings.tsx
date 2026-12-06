/**
 * HybridPartSettings — the settings of the part selected on the crossover band of the hybrid
 * card: the wave solver's (grid, IR length, precision, level match) or the rays' (image
 * sources, ray tracing and rays, diffraction; air, parallel processing and the engine options under "Additional settings").
 * The crossover itself is set on the band only.
 *
 * The parent colours them with the part's colour (`--section-accent`).
 */

'use client';

import {
  HYBRID,
  PFFDTD,
  PYROOMACOUSTICS_DEFAULT_MAX_ORDER,
  PYROOMACOUSTICS_MAX_ORDER_MAX,
  PYROOMACOUSTICS_MAX_ORDER_MIN,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MAX,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MIN,
} from '@/utils/constants';
import { OptionalHoverTip } from '@/components/ui/HoverTip';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { ToggleField } from '@/components/ui/ToggleField';
import { useDocHelp } from '@/hooks/useDocHelp';
import { gpuLimitZone } from '@/lib/acoustics/pffdtd-grid';
import { GeometricEngineSettings } from './GeometricEngineSettings';
import { PffdtdPrecisionToggle } from './PffdtdPrecisionToggle';
import { PffdtdGridSpacingSlider } from './PffdtdGridSpacingSlider';
import type { GeometricEngineSettings as EngineSettings, HybridSettings } from '@/types/acoustics';

type SetField = <K extends keyof HybridSettings>(field: K, value: HybridSettings[K]) => void;

interface PartSettingsProps {
  settings: HybridSettings;
  set: SetField;
  isModified: (field: keyof HybridSettings) => boolean;
  disabled: boolean;
}

/** Doc entries of the part controls (content/docs): the ray part shares the ray-tracing card's, the wave part the wave card's. */
const RAYS_DOC_ID = 'simulation.ray-tracing';
const WAVE_DOC_ID = 'simulation.wave';
const HYBRID_DOC_ID = 'simulation.hybrid';

/** The wave part's colour (its toggles are tinted with it, CrossoverBand's wave colour). */
const WAVE_COLOR = 'var(--color-material-start)';

interface WavePartSettingsProps extends PartSettingsProps {
  /** Both parts run (the crossover rule and the level match only apply then). */
  joined: boolean;
  waveSpacing: number | null;
  ppwMax: number | null;
  gpuTitle?: string;
  /** Points per wavelength / precision the simulation actually used when they differ from the card's (orange). */
  usedPpw?: number | null;
  usedPrecision?: HybridSettings['precision'] | null;
  usedTitle?: string;
  /** The card is generated (solid blue): the toggles drop their blue section tint. */
  onBlue?: boolean;
}

export function WavePartSettings({
  settings: s, set, isModified, disabled, joined, waveSpacing, ppwMax, gpuTitle, usedPpw = null, usedPrecision = null, usedTitle, onBlue = false,
}: WavePartSettingsProps) {
  const autoDuration = s.duration === null;
  const docHelp = useDocHelp();
  const ppwGpu = gpuLimitZone(ppwMax, PFFDTD.PPW_MIN, PFFDTD.PPW_MAX, 'above');
  const ppwMarkers = [
    ...ppwGpu.markers,
    ...(usedPpw !== null
      ? [{ value: Math.min(Math.max(usedPpw, PFFDTD.PPW_MIN), PFFDTD.PPW_MAX), label: `used ${Math.round(usedPpw)}` }]
      : []),
  ];
  // The wave band's top frequency (known once the crossover is): the grid is then set as a spacing.
  const waveFmax = waveSpacing !== null ? PFFDTD.SPEED_OF_SOUND / (waveSpacing * s.ppw) : null;
  const sliderTitle = [gpuTitle, usedPpw !== null ? usedTitle : undefined].filter(Boolean).join('\n') || undefined;
  return (
    <div className="card-stack--md">
      {waveFmax !== null ? (
        <PffdtdGridSpacingSlider
          fmax={waveFmax}
          ppw={s.ppw}
          precision={s.precision}
          onChange={(v) => set('ppw', v)}
          disabled={disabled}
          modified={isModified('ppw')}
          gpuMaxPpw={ppwMax}
          usedPpw={usedPpw}
          title={sliderTitle}
        />
      ) : (
        // no crossover yet (no room estimate): the spacing is unknown, so the grid is set per wavelength
        <RangeSlider
          label="Grid points per wavelength"
          modified={isModified('ppw')}
          value={s.ppw}
          min={PFFDTD.PPW_MIN}
          max={PFFDTD.PPW_MAX}
          step={1}
          onChange={(v) => set('ppw', v)}
          disabled={disabled}
          defaultValue={HYBRID.DEFAULT_PPW}
          markers={ppwMarkers}
          shadedRange={ppwGpu.shadedRange}
          sliderTitle={sliderTitle}
        />
      )}
      <ToggleField
        checked={autoDuration}
        onChange={(on) => set('duration', on ? null : PFFDTD.DEFAULT_DURATION)}
        label="Length from the room's decay"
        help={docHelp(`${WAVE_DOC_ID}.duration`)}
        modified={isModified('duration')}
        disabled={disabled}
        color={WAVE_COLOR}
        onBlueBackground={onBlue}
      />
      {!autoDuration && (
        <RangeSlider
          label="Wave IR length"
          unit="s"
          value={s.duration ?? PFFDTD.DEFAULT_DURATION}
          min={PFFDTD.DURATION_MIN}
          max={PFFDTD.DURATION_MAX}
          step={PFFDTD.DURATION_STEP}
          onChange={(v) => set('duration', v)}
          disabled={disabled}
          defaultValue={PFFDTD.DEFAULT_DURATION}
        />
      )}
      <PffdtdPrecisionToggle
        precision={s.precision}
        onChange={(v) => set('precision', v)}
        disabled={disabled}
        modified={isModified('precision')}
        color={WAVE_COLOR}
        onBlueBackground={onBlue}
      />
      {usedPrecision !== null && (
        <OptionalHoverTip label={usedTitle}>
          <span className="text-xxs leading-4" style={{ color: 'var(--color-warning)' }}>
            The simulation used {usedPrecision} precision.
          </span>
        </OptionalHoverTip>
      )}
      {joined && (
        <ToggleField
          checked={s.level_match}
          onChange={(v) => set('level_match', v)}
          label="Match levels at the crossover"
          help={docHelp(`${HYBRID_DOC_ID}.level_match`)}
          modified={isModified('level_match')}
          disabled={disabled}
          color={WAVE_COLOR}
          onBlueBackground={onBlue}
        />
      )}
    </div>
  );
}

interface RaysPartSettingsProps extends PartSettingsProps {
  /** Several fields in one update (two `set` calls in a row lose the first). */
  setMany: (patch: Partial<HybridSettings>) => void;
}

export function RaysPartSettings({ settings: s, set, setMany, isModified, disabled }: RaysPartSettingsProps) {
  const docHelp = useDocHelp();
  const help = (key: string) => docHelp(`${RAYS_DOC_ID}.${key}`);
  return (
    <div className="card-stack--md">
      <RangeSlider
        label="Image-Source order"
        help={help('max_order')}
        modified={isModified('max_order')}
        value={s.max_order}
        min={PYROOMACOUSTICS_MAX_ORDER_MIN}
        max={PYROOMACOUSTICS_MAX_ORDER_MAX}
        step={1}
        onChange={(v) => set('max_order', v)}
        disabled={disabled}
        defaultValue={PYROOMACOUSTICS_DEFAULT_MAX_ORDER}
      />
      <div className="card-stack--tight">
        <ToggleField
          checked={s.ray_tracing}
          onChange={(v) => set('ray_tracing', v)}
          label="Ray tracing (late reverberation)"
          modified={isModified('ray_tracing')}
          disabled={disabled}
        />
        {s.ray_tracing && (
          <RangeSlider
            label="Rays"
            help={help('n_rays')}
            modified={isModified('n_rays')}
            value={s.n_rays}
            min={PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MIN}
            max={Math.max(PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MAX, s.n_rays)}
            step={1000}
            onChange={(v) => set('n_rays', v)}
            disabled={disabled}
            defaultValue={PYROOMACOUSTICS_RAY_TRACING_N_RAYS}
            showLabels
          />
        )}
      </div>
      <GeometricEngineSettings
        settings={s}
        onChange={(field, value) => set(field as keyof HybridSettings, value as HybridSettings[keyof HybridSettings])}
        onChangeMany={setMany}
        isModified={(field: keyof EngineSettings) => isModified(field)}
        disabled={disabled}
        lockEngine
        additionalVariant="section"
        additionalExtraModified={isModified('air_absorption') || isModified('parallel')}
        airAbsorption={(
          <ToggleField
            checked={s.air_absorption}
            onChange={(v) => set('air_absorption', v)}
            label="Air absorption"
            help={help('air_absorption')}
            modified={isModified('air_absorption')}
            disabled={disabled}
          />
        )}
        additionalExtra={(
          <ToggleField
            checked={s.parallel}
            onChange={(v) => set('parallel', v)}
            label="Parallel processing"
            help={help('parallel')}
            modified={isModified('parallel')}
            disabled={disabled}
          />
        )}
      />
    </div>
  );
}
