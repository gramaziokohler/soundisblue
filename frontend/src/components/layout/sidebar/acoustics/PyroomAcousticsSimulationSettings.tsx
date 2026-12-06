/**
 * PyroomAcousticsSimulationSettings Component
 * 
 * Settings UI for Pyroomacoustics acoustic simulation.
 * Extracted from PyroomAcousticsSimulationSection for use in SimulationTab.
 * 
 * Note: Action button, progress bar, and stop button are handled at the Card level.
 */

'use client';

import {
  PYROOMACOUSTICS_MAX_ORDER_MIN,
  PYROOMACOUSTICS_MAX_ORDER_MAX,
  PYROOMACOUSTICS_DEFAULT_MAX_ORDER,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MIN,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MAX,
  PYROOMACOUSTICS_DEFAULT_PARALLEL,
  PYROOMACOUSTICS_SIMULATION_MODE_MONO,
  PYROOMACOUSTICS_SIMULATION_MODE_FOA,
  PYROOMACOUSTICS_SIMULATION_MODE_NAMES,
  SIMULATION_OUTPUT_SOA,
  SIMULATION_OUTPUT_TOA,
  GRID_HEATMAP,
} from '@/utils/constants';
import { useGridRunActive } from '@/hooks/useGridRunActive';
import { useDocHelp } from '@/hooks/useDocHelp';
import { useAcousticPathsStore } from '@/store';
import { outputChoice, settingsForOutputChoice, usesCompasAcoustics } from '@/lib/acoustics/geometric-engine';
import { GeometricEngineSettings } from './GeometricEngineSettings';
import type { GeometricEngineSettings as EngineSettings } from '@/types/acoustics';
import { useState } from 'react';
import { useAcousticRegionBounds } from '@/hooks/useAcousticRegionBounds';
import { estimateRayCount } from '@/lib/acoustics/ray-count-estimate';
import type { PyroomAcousticsSimulationConfig } from '@/types/acoustics';
import { ToggleField } from '@/components/ui/ToggleField';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { CardSelect } from '@/components/ui/CardSelect';
import { HelpText } from '@/components/ui/HelpText';
import { AcousticMaterialChips } from './AcousticMaterialChips';
import { ModifiedMark, useIsFieldModified } from '@/components/ui/ModifiedMark';

const RAYS_STEP = 1000;
/** Doc entry of the card's controls (content/docs/ray-tracing.ts). */
const DOC_ID = 'simulation.ray-tracing';

interface PyroomAcousticsSimulationSettingsProps {
  config: PyroomAcousticsSimulationConfig;
  onUpdateConfig: (updates: Partial<PyroomAcousticsSimulationConfig>) => void;
}

export function PyroomAcousticsSimulationSettings({
  config,
  onUpdateConfig
}: PyroomAcousticsSimulationSettingsProps) {
  
  const { bounds: modelBounds, isAcousticLayer } = useAcousticRegionBounds();
  // a ray-traced run with grid listeners maps them: MONO / FOA only (GRID_HEATMAP)
  const gridRun = useGridRunActive(config.settings.ray_tracing);
  const docHelp = useDocHelp();
  const help = (key: string) => docHelp(`${DOC_ID}.${key}`);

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
  const [raysMax, setRaysMax] = useState(() =>
    Math.max(PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MAX, config.settings.n_rays)
  );
  const handleRaysMaxChange = (requested: number) => {
    const nextMax = Math.max(
      PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MIN + RAYS_STEP,
      Math.round(requested / RAYS_STEP) * RAYS_STEP
    );
    setRaysMax(nextMax);
    if (config.settings.n_rays > nextMax) handleSettingChange('n_rays', nextMax);
  };

  const capabilities = useAcousticPathsStore((s) => s.capabilities);
  const hoaAvailable = usesCompasAcoustics(config.settings, capabilities);

  const isModified = useIsFieldModified();
  const isSettingModified = (field: keyof PyroomAcousticsSimulationConfig['settings']) =>
    isModified(`settings.${field}`);

  const handleSettingChange = (field: keyof PyroomAcousticsSimulationConfig['settings'], value: any) => {
    onUpdateConfig({
      settings: {
        ...config.settings,
        [field]: value
      }
    } as Partial<PyroomAcousticsSimulationConfig>);
  };

  /** Mode and ambisonic order change together (one update, one undo step). */
  const handleOutputChoice = (choice: string) => {
    onUpdateConfig({
      settings: { ...config.settings, ...settingsForOutputChoice(choice) },
    } as Partial<PyroomAcousticsSimulationConfig>);
  };

  return (
    <div className="card-stack">

      {/* Note: Error display is handled at Card level for consistency */}

      {/* Simulation Mode Dropdown (SOA / TOA = "hoa" at order 2 / 3) */}
      <div>
        <label className="text-xxs card-label text-secondary-hover">
          <HelpText help={help('simulation_mode')}>Simulation Mode</HelpText>{(isSettingModified('simulation_mode') || isSettingModified('ambisonic_order')) && <ModifiedMark />}
        </label>

        <CardSelect
          value={outputChoice(config.settings.simulation_mode, config.settings)}
          onChange={handleOutputChoice}
          disabled={config.isRunning}
          options={[
            {
              value: PYROOMACOUSTICS_SIMULATION_MODE_MONO,
              label: PYROOMACOUSTICS_SIMULATION_MODE_NAMES[PYROOMACOUSTICS_SIMULATION_MODE_MONO],
            },
            {
              value: PYROOMACOUSTICS_SIMULATION_MODE_FOA,
              label: PYROOMACOUSTICS_SIMULATION_MODE_NAMES[PYROOMACOUSTICS_SIMULATION_MODE_FOA],
            },
            ...([SIMULATION_OUTPUT_SOA, SIMULATION_OUTPUT_TOA] as const).map((value) => ({
              value,
              label: PYROOMACOUSTICS_SIMULATION_MODE_NAMES[value],
              disabled: !hoaAvailable || gridRun,
              title: gridRun
                ? GRID_HEATMAP.LOCK_REASON
                : hoaAvailable
                  ? `${value === SIMULATION_OUTPUT_SOA ? 'Second' : 'Third'}-order ambisonics`
                  : 'Needs the compas_acoustics engine',
            })),
          ]}
        />
      </div>

      {/* Materials, where the hybrid and wave-based cards show them */}
      <AcousticMaterialChips modified={isModified('materials')} />

      {/* Image Source Order Slider */}
      <RangeSlider
        label="Image-Source order"
        help={help('max_order')}
        modified={isSettingModified('max_order')}
        value={config.settings.max_order}
        min={PYROOMACOUSTICS_MAX_ORDER_MIN}
        max={PYROOMACOUSTICS_MAX_ORDER_MAX}
        step={1}
        onChange={(value) => handleSettingChange('max_order', value)}
        disabled={config.isRunning}
        defaultValue={PYROOMACOUSTICS_DEFAULT_MAX_ORDER}
      />

      {/* Ray tracing toggle and its ray count — a related group */}
      <div className="card-stack--tight">
        <ToggleField
          checked={config.settings.ray_tracing}
          onChange={(checked) => handleSettingChange('ray_tracing', checked)}
          label="Ray tracing (hybrid)"
          help={help('ray_tracing')}
          modified={isSettingModified('ray_tracing')}
          disabled={config.isRunning}
        />
        {config.settings.ray_tracing && (
          <RangeSlider
            label="Rays"
            help={help('n_rays')}
            modified={isSettingModified('n_rays')}
            value={config.settings.n_rays}
            min={PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MIN}
            max={raysMax}
            onMaxChange={handleRaysMaxChange}
            step={RAYS_STEP}
            onChange={(value) => handleSettingChange('n_rays', value)}
            disabled={config.isRunning}
            defaultValue={PYROOMACOUSTICS_RAY_TRACING_N_RAYS}
            showLabels
            markers={rayMarkers}
            sliderTitle={rayTooltip}
          />
        )}
      </div>

      {/* compas_acoustics engine: reverb tail, diffraction, then Additional settings (air, seed, parallel processing) */}
      <GeometricEngineSettings
        settings={config.settings}
        onChange={(field, value) => handleSettingChange(field as keyof PyroomAcousticsSimulationConfig['settings'], value)}
        onChangeMany={(patch) => onUpdateConfig({
          settings: { ...config.settings, ...patch },
        } as Partial<PyroomAcousticsSimulationConfig>)}
        isModified={(field: keyof EngineSettings) => isSettingModified(field)}
        disabled={config.isRunning}
        gridRun={gridRun}
        additionalExtraModified={isSettingModified('air_absorption') || isSettingModified('parallel')}
        airAbsorption={(
          <ToggleField
            checked={config.settings.air_absorption}
            onChange={(checked) => handleSettingChange('air_absorption', checked)}
            label="Air absorption"
            help={help('air_absorption')}
            modified={isSettingModified('air_absorption')}
            disabled={config.isRunning}
          />
        )}
        additionalExtra={(
          <ToggleField
            checked={config.settings.parallel ?? PYROOMACOUSTICS_DEFAULT_PARALLEL}
            onChange={(checked) => handleSettingChange('parallel', checked)}
            label="Parallel processing"
            help={help('parallel')}
            modified={isSettingModified('parallel')}
            disabled={config.isRunning}
          />
        )}
      />

      {/* Note: Action button, progress bar, and stop button are rendered by Card component */}
    </div>
  );
}
