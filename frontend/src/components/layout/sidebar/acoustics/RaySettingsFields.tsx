/**
 * RaySettingsFields — the ray controls of a simulation card, one codebase for the ray-tracing card
 * and the hybrid card's ray part: Image-Source order, the ray tracing toggle and its Rays slider
 * (a "rec" marker with the recommended count, a max editable by double-clicking its label), then
 * the geometric engine's own controls (GeometricEngineSettings) with air absorption and parallel
 * processing under "Additional settings".
 *
 * Renders a fragment: the parent's `card-stack--md` spaces the controls. The card keeps what it owns
 * (the simulation mode, the settings it writes to) and hands them in as props.
 */

'use client';

import { useState } from 'react';
import {
  PYROOMACOUSTICS_DEFAULT_MAX_ORDER,
  PYROOMACOUSTICS_DEFAULT_PARALLEL,
  PYROOMACOUSTICS_MAX_ORDER_MAX,
  PYROOMACOUSTICS_MAX_ORDER_MIN,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MAX,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MIN,
} from '@/utils/constants';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { ToggleField } from '@/components/ui/ToggleField';
import { useAcousticRegionBounds } from '@/hooks/useAcousticRegionBounds';
import { useDocHelp } from '@/hooks/useDocHelp';
import { estimateRayCount } from '@/lib/acoustics/ray-count-estimate';
import type { GeometricEngineSettings as EngineSettings } from '@/types/acoustics';
import { GeometricEngineSettings } from './GeometricEngineSettings';

const RAYS_STEP = 1000;
/** Doc entry of the controls (content/docs/ray-tracing.ts). */
const DOC_ID = 'simulation.ray-tracing';

/** The settings both cards (ray-tracing, hybrid) hold for their ray part. */
export type RayFields = EngineSettings & {
  simulation_mode: string;
  max_order: number;
  ray_tracing: boolean;
  n_rays: number;
  air_absorption: boolean;
  parallel: boolean;
};

interface RaySettingsFieldsProps {
  settings: RayFields;
  /** Writes the changed fields in one update (two calls in a row would lose the first: the parent spreads its settings). */
  onChange: (patch: Partial<RayFields>) => void;
  isModified: (field: keyof RayFields) => boolean;
  disabled?: boolean;
  /** Label of the ray tracing toggle (the card says what the rays are for). */
  rayTracingLabel: string;
  /** The hybrid card always runs compas_acoustics: no engine choice. */
  lockEngine?: boolean;
  additionalVariant?: 'link' | 'section' | 'inline';
  /** A ray-traced run with grid listeners: SH-moments tail only, no diffraction (GRID_HEATMAP). */
  gridRun?: boolean;
}

export function RaySettingsFields({
  settings: s,
  onChange,
  isModified,
  disabled = false,
  rayTracingLabel,
  lockEngine = false,
  additionalVariant,
  gridRun = false,
}: RaySettingsFieldsProps) {
  const docHelp = useDocHelp();
  const help = (key: string) => docHelp(`${DOC_ID}.${key}`);
  const { bounds: modelBounds, isAcousticLayer } = useAcousticRegionBounds();

  // Recommended ray count (Vorländer receiver-sphere criterion — theory and sources in
  // lib/acoustics/ray-count-estimate.ts). Shown as a "rec" tick + the slider's tooltip.
  const rayEstimate = estimateRayCount(modelBounds);
  const rayMarkers = rayEstimate
    ? [{ value: rayEstimate.recommended, label: 'rec' }]
    : undefined;
  const rayTooltip = rayEstimate
    ? `Recommended ≈ ${rayEstimate.recommended.toLocaleString()} (${Math.round(rayEstimate.volume).toLocaleString()} m³ ${isAcousticLayer ? 'acoustic layer' : 'model'} bbox)`
    : undefined;

  // Slider max for Rays — editable by double-clicking the max label. Seeded from the saved
  // n_rays so a value above the default max (from an earlier edit) isn't clipped on reload.
  const [raysMax, setRaysMax] = useState(() => Math.max(PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MAX, s.n_rays));
  const handleRaysMaxChange = (requested: number) => {
    const nextMax = Math.max(
      PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MIN + RAYS_STEP,
      Math.round(requested / RAYS_STEP) * RAYS_STEP,
    );
    setRaysMax(nextMax);
    if (s.n_rays > nextMax) onChange({ n_rays: nextMax });
  };

  return (
    <>
      <RangeSlider
        label="Image-Source order"
        help={help('max_order')}
        modified={isModified('max_order')}
        value={s.max_order}
        min={PYROOMACOUSTICS_MAX_ORDER_MIN}
        max={PYROOMACOUSTICS_MAX_ORDER_MAX}
        step={1}
        onChange={(v) => onChange({ max_order: v })}
        disabled={disabled}
        defaultValue={PYROOMACOUSTICS_DEFAULT_MAX_ORDER}
      />

      {/* Ray tracing toggle and its ray count — a related group */}
      <div className="card-stack--tight">
        <ToggleField
          checked={s.ray_tracing}
          onChange={(v) => onChange({ ray_tracing: v })}
          label={rayTracingLabel}
          help={help('ray_tracing')}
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
            max={raysMax}
            onMaxChange={handleRaysMaxChange}
            step={RAYS_STEP}
            onChange={(v) => onChange({ n_rays: v })}
            disabled={disabled}
            defaultValue={PYROOMACOUSTICS_RAY_TRACING_N_RAYS}
            showLabels
            markers={rayMarkers}
            sliderTitle={rayTooltip}
          />
        )}
      </div>

      {/* compas_acoustics engine: reverb tail, diffraction, then Additional settings (air, seed, parallel processing) */}
      <GeometricEngineSettings
        settings={s}
        onChange={(field, value) => onChange({ [field]: value })}
        onChangeMany={onChange}
        isModified={isModified}
        disabled={disabled}
        lockEngine={lockEngine}
        additionalVariant={additionalVariant}
        gridRun={gridRun}
        additionalExtraModified={isModified('air_absorption') || isModified('parallel')}
        airAbsorption={(
          <ToggleField
            checked={s.air_absorption}
            onChange={(v) => onChange({ air_absorption: v })}
            label="Air absorption"
            help={help('air_absorption')}
            modified={isModified('air_absorption')}
            disabled={disabled}
          />
        )}
        additionalExtra={(
          <ToggleField
            checked={s.parallel ?? PYROOMACOUSTICS_DEFAULT_PARALLEL}
            onChange={(v) => onChange({ parallel: v })}
            label="Parallel processing"
            help={help('parallel')}
            modified={isModified('parallel')}
            disabled={disabled}
          />
        )}
      />
    </>
  );
}
