/**
 * HybridPartSettings — the settings of the part selected on the crossover band of the hybrid
 * card: the wave solver's (grid, IR length, precision, level match) or the rays' (image
 * sources, ray tracing and rays, diffraction; air, parallel processing and the engine options under "Additional settings").
 * The crossover itself is set on the band only.
 *
 * The parent colours them with the part's colour (`--section-accent`).
 */

'use client';

import { HYBRID, PFFDTD } from '@/utils/constants';
import { OptionalHoverTip } from '@/components/ui/HoverTip';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { ToggleField } from '@/components/ui/ToggleField';
import { useDocHelp } from '@/hooks/useDocHelp';
import { gpuLimitZone } from '@/lib/acoustics/pffdtd-grid';
import { RaySettingsFields } from './RaySettingsFields';
import { PffdtdPrecisionToggle } from './PffdtdPrecisionToggle';
import { PffdtdGridSpacingSlider } from './PffdtdGridSpacingSlider';
import type { HybridSettings } from '@/types/acoustics';

type SetField = <K extends keyof HybridSettings>(field: K, value: HybridSettings[K]) => void;

interface PartSettingsProps {
  settings: HybridSettings;
  set: SetField;
  isModified: (field: keyof HybridSettings) => boolean;
  disabled: boolean;
}

/** Doc entries of the wave part's controls (content/docs); the ray part's (RaySettingsFields) are the ray-tracing card's. */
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

export function RaysPartSettings({ settings: s, setMany, isModified, disabled }: RaysPartSettingsProps) {
  return (
    <div className="card-stack--md">
      <RaySettingsFields
        settings={s}
        onChange={setMany}
        isModified={isModified}
        disabled={disabled}
        rayTracingLabel="Ray tracing (late reverberation)"
        lockEngine
        additionalVariant="section"
      />
    </div>
  );
}
