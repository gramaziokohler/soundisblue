/**
 * PyroomAcousticsSimulationSettings Component
 *
 * Setup of the ray-tracing card, laid out like the hybrid card's: simulation mode (Mono / FOA / SOA /
 * TOA), the assigned materials as chips, then "Simulation settings" with the ray controls
 * (RaySettingsFields, shared with the hybrid card's ray part). No GPU notice or crossover band: the
 * rays need neither.
 *
 * Note: Action button, progress bar, and stop button are handled at the Card level.
 */

'use client';

import {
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
import type { PyroomAcousticsSimulationConfig } from '@/types/acoustics';
import { CardSelect } from '@/components/ui/CardSelect';
import { HelpText } from '@/components/ui/HelpText';
import { AcousticMaterialChips } from './AcousticMaterialChips';
import { RaySettingsFields, type RayFields } from './RaySettingsFields';
import { ModifiedMark, useIsFieldModified } from '@/components/ui/ModifiedMark';

/** Doc entry of the card's controls (content/docs/ray-tracing.ts). */
const DOC_ID = 'simulation.ray-tracing';

type Settings = PyroomAcousticsSimulationConfig['settings'];

interface PyroomAcousticsSimulationSettingsProps {
  config: PyroomAcousticsSimulationConfig;
  onUpdateConfig: (updates: Partial<PyroomAcousticsSimulationConfig>) => void;
}

export function PyroomAcousticsSimulationSettings({
  config,
  onUpdateConfig
}: PyroomAcousticsSimulationSettingsProps) {

  // a ray-traced run with grid listeners maps them: MONO / FOA only (GRID_HEATMAP)
  const gridRun = useGridRunActive(config.settings.ray_tracing);
  const docHelp = useDocHelp();
  const help = (key: string) => docHelp(`${DOC_ID}.${key}`);

  const capabilities = useAcousticPathsStore((s) => s.capabilities);
  const hoaAvailable = usesCompasAcoustics(config.settings, capabilities);

  const isModified = useIsFieldModified();
  const isSettingModified = (field: keyof Settings) => isModified(`settings.${field}`);

  const handleSettingsChange = (patch: Partial<RayFields>) => {
    onUpdateConfig({ settings: { ...config.settings, ...patch } });
  };

  /** Mode and ambisonic order change together (one update, one undo step). */
  const handleOutputChoice = (choice: string) => {
    onUpdateConfig({
      settings: { ...config.settings, ...settingsForOutputChoice(choice) },
    });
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

      <div className="card-stack--md">
        <span className="text-xxs text-secondary-hover">
          Simulation settings{isRayFieldModified(isSettingModified) && <ModifiedMark />}
        </span>
        <RaySettingsFields
          settings={config.settings}
          onChange={handleSettingsChange}
          isModified={isSettingModified}
          disabled={config.isRunning}
          rayTracingLabel="Ray tracing (hybrid)"
          gridRun={gridRun}
        />
      </div>

      {/* Note: Action button, progress bar, and stop button are rendered by Card component */}
    </div>
  );
}

/** Any ray setting of the group changed since the card was generated (flags the group's label). */
const RAY_GROUP_FIELDS: (keyof RayFields)[] = [
  'max_order', 'ray_tracing', 'n_rays', 'air_absorption', 'parallel',
  'engine', 'diffraction', 'tail', 'n_slopes', 'ray_energy_threshold_db', 'seed',
  'scattering_split', 'air_temperature', 'air_humidity', 'excluded_edges', 'paths_diffraction', 'paths_max_order',
];

function isRayFieldModified(isSettingModified: (field: keyof Settings) => boolean): boolean {
  return RAY_GROUP_FIELDS.some(isSettingModified);
}
