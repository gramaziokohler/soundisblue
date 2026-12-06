/**
 * GeometricEngineSettings — the controls of the geometric (ray) engine that go beyond image
 * sources and rays: the ambisonic reverb tail, edge diffraction, and, collapsed under
 * "Additional settings", the engine itself, decay slopes, air (absorption, custom temperature and
 * humidity), ray energy cut, seed and the card's parallel processing.
 *
 * Shared by the ray-tracing card and the hybrid (wave + rays) card. What the chosen engine
 * cannot run is disabled with the reason in its tooltip, and anything the run will adjust is
 * listed in a notice, so the card never promises a result the backend will not give.
 */

'use client';

import { useEffect, type ReactNode } from 'react';
import { CollapsibleGroup } from '@/components/ui/CollapsibleGroup';
import { useAcousticPathsStore } from '@/store';
import { useDocHelp } from '@/hooks/useDocHelp';
import { useUIStore } from '@/store/uiStore';
import { CardSelect } from '@/components/ui/CardSelect';
import { HelpText } from '@/components/ui/HelpText';
import { HoverTip } from '@/components/ui/HoverTip';
import { ModifiedMark } from '@/components/ui/ModifiedMark';
import { Notice } from '@/components/ui/Notice';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { ToggleField } from '@/components/ui/ToggleField';
import { GA_ENGINE, GRID_HEATMAP } from '@/utils/constants';
import {
  effectiveEngineSettings,
  isAmbisonicMode,
  normalizeTail,
  supportsMomentsTail,
  temperatureForSoundSpeed,
  usesCompasAcoustics,
} from '@/lib/acoustics/geometric-engine';
import type { GeometricEngineSettings as EngineSettings } from '@/types/acoustics';

type Settings = EngineSettings & { simulation_mode: string };

/** Doc entry of these controls (content/docs/ray-tracing.ts): the hybrid card's ray part shares them. */
const DOC_ID = 'simulation.ray-tracing';

interface GeometricEngineSettingsProps {
  settings: Settings;
  onChange: <K extends keyof EngineSettings>(field: K, value: EngineSettings[K]) => void;
  isModified: (field: keyof EngineSettings) => boolean;
  disabled?: boolean;
  /** The hybrid card always runs compas_acoustics: no engine choice. */
  lockEngine?: boolean;
  /** Look of the "Additional settings" header (CollapsibleGroup); default the small link, `inline` = no group. */
  additionalVariant?: 'link' | 'section' | 'inline';
  /** Several fields in one update (a handler that calls `onChange` twice loses the first change: both parents spread a stale settings object). */
  onChangeMany: (patch: Partial<EngineSettings>) => void;
  /** The air absorption toggle, placed directly above the custom air temperature group (it belongs to the card, not to the engine settings). */
  airAbsorption?: ReactNode;
  /** Controls placed last in "Additional settings" (parallel processing). */
  additionalExtra?: ReactNode;
  /** The air absorption / extra controls changed since the card was generated (flags the header). */
  additionalExtraModified?: boolean;
  /** A ray-traced run with grid listeners: SH-moments tail only, no diffraction (GRID_HEATMAP). */
  gridRun?: boolean;
}

const ADDITIONAL_FIELDS: (keyof EngineSettings)[] = [
  'engine', 'paths_diffraction', 'paths_max_order', 'excluded_edges', 'n_slopes', 'scattering_split', 'air_temperature', 'air_humidity', 'ray_energy_threshold_db', 'seed',
];

export function GeometricEngineSettings({
  settings,
  onChange,
  onChangeMany,
  isModified,
  disabled = false,
  lockEngine = false,
  additionalVariant = 'link',
  airAbsorption,
  additionalExtra,
  additionalExtraModified = false,
  gridRun = false,
}: GeometricEngineSettingsProps) {
  const capabilities = useAcousticPathsStore((s) => s.capabilities);
  const loadCapabilities = useAcousticPathsStore((s) => s.loadCapabilities);
  const showListenerPaths = useAcousticPathsStore((s) => s.showListenerPaths);
  const globalSoundSpeed = useUIStore((s) => s.globalSoundSpeed);
  const docHelp = useDocHelp();
  const help = (key: string) => docHelp(`${DOC_ID}.${key}`);

  useEffect(() => {
    void loadCapabilities();
  }, [loadCapabilities]);

  const ca = lockEngine || usesCompasAcoustics(settings, capabilities);
  const ambisonic = isAmbisonicMode(settings.simulation_mode);
  const diffraction = settings.diffraction ?? GA_ENGINE.DIFFRACTION_OFF;
  const tail = normalizeTail(settings.tail) ?? GA_ENGINE.TAIL_DEFAULT;
  const showTail = ambisonic && ca;
  const { changes } = effectiveEngineSettings(settings, lockEngine ? null : capabilities, gridRun && ca);
  const needsCa = 'Needs the compas_acoustics engine';
  const customAir = settings.air_temperature !== undefined && settings.air_temperature !== null;
  const derivedTemperature = Math.round(temperatureForSoundSpeed(globalSoundSpeed) * 10) / 10;
  const engineOptions = [GA_ENGINE.AUTO, GA_ENGINE.COMPAS_ACOUSTICS, GA_ENGINE.PYROOMACOUSTICS].map((value) => ({
    value,
    label: value === GA_ENGINE.AUTO && capabilities
      ? `${GA_ENGINE.NAMES[value]} (${GA_ENGINE.NAMES[capabilities.default] ?? capabilities.default})`
      : GA_ENGINE.NAMES[value],
    disabled: value !== GA_ENGINE.AUTO && capabilities ? !capabilities.engines[value]?.available : false,
    title: value !== GA_ENGINE.AUTO && capabilities && !capabilities.engines[value]?.available
      ? 'Not installed on the server' : undefined,
  }));
  const momentsBlocked = !supportsMomentsTail(settings.simulation_mode);
  const tailOptions = Object.keys(GA_ENGINE.TAIL_NAMES).map((value) => {
    const blocked = value === GA_ENGINE.TAIL_MOMENTS && momentsBlocked;
    const gridBlocked = gridRun && value !== GA_ENGINE.TAIL_MOMENTS;
    return {
      value,
      label: GA_ENGINE.TAIL_NAMES[value],
      disabled: blocked || gridBlocked,
      title: gridBlocked
        ? GRID_HEATMAP.LOCK_REASON
        : blocked ? 'First order (FOA) only: not available for SOA / TOA' : GA_ENGINE.TAIL_HINTS[value],
    };
  });

  return (
    <div className="card-stack">
      {/* Ambisonic late field (compas_acoustics: FDN, or the rays' SH moments at FOA) */}
      {showTail && (
        <div>
          <HoverTip label={GA_ENGINE.TAIL_HINTS[tail]}>
            <label className="text-xxs card-label text-secondary-hover">
              <HelpText help={help('tail')}>Reverb tail</HelpText>{isModified('tail') && <ModifiedMark />}
            </label>
          </HoverTip>
          <CardSelect
            value={gridRun ? GA_ENGINE.TAIL_MOMENTS : tail}
            onChange={(v) => onChange('tail', v)}
            disabled={disabled}
            options={tailOptions}
          />
        </div>
      )}

      {/* Edge diffraction */}
      <div>
        <HoverTip label={gridRun ? GRID_HEATMAP.LOCK_REASON : GA_ENGINE.DIFFRACTION_HINTS[diffraction]}>
          <label className="text-xxs card-label text-secondary-hover">
            <HelpText help={help('diffraction')}>Edge diffraction</HelpText>{isModified('diffraction') && <ModifiedMark />}
          </label>
        </HoverTip>
        <CardSelect
          value={ca && !gridRun ? diffraction : GA_ENGINE.DIFFRACTION_OFF}
          onChange={(v) => onChange('diffraction', v)}
          disabled={disabled || !ca || gridRun}
          options={Object.keys(GA_ENGINE.DIFFRACTION_NAMES).map((value) => ({
            value,
            label: GA_ENGINE.DIFFRACTION_NAMES[value],
            disabled: value === 'btms' && !ambisonic,
            title: value === 'btms' && !ambisonic
              ? 'BTMS needs an ambisonic output (FOA / HOA)'
              : !ca ? needsCa : GA_ENGINE.DIFFRACTION_HINTS[value],
          }))}
        />
      </div>

      {changes.map((change) => <Notice key={change} type="warning" message={change} />)}

      <CollapsibleGroup
        label="Additional settings"
        variant={additionalVariant}
        modified={additionalExtraModified || ADDITIONAL_FIELDS.some(isModified)}
      >
        {!lockEngine && (
          <div>
            <label className="text-xxs card-label text-secondary-hover">
              <HelpText help={help('engine')}>Engine</HelpText>{isModified('engine') && <ModifiedMark />}
            </label>
            <CardSelect
              value={settings.engine ?? GA_ENGINE.AUTO}
              onChange={(v) => onChange('engine', v)}
              disabled={disabled}
              options={engineOptions}
            />
          </div>
        )}

        {/* Sound paths the run stores, drawn when an IR is hovered / selected */}
        <HoverTip label={!ca ? needsCa : diffraction === GA_ENGINE.DIFFRACTION_OFF
          ? 'Turn edge diffraction on first'
          : 'Hovering or selecting an IR also draws the first-order diffracted paths'}>
          <div>
            <ToggleField
              checked={!!settings.paths_diffraction && diffraction !== GA_ENGINE.DIFFRACTION_OFF}
              onChange={(v) => onChange('paths_diffraction', v)}
              label="Show diffracted paths"
              help={help('paths_diffraction')}
              modified={isModified('paths_diffraction')}
              disabled={disabled || !ca || diffraction === GA_ENGINE.DIFFRACTION_OFF}
            />
          </div>
        </HoverTip>
        <HoverTip label="Selecting a listener in the 3D view draws the image-source paths of every source to it (the active simulation's)">
          <div>
            <ToggleField
              checked={showListenerPaths}
              onChange={(v) => useAcousticPathsStore.getState().setShowListenerPaths(v)}
              label="Show image-source paths"
            />
          </div>
        </HoverTip>
        <HoverTip label={!ca ? needsCa : "Hovering or selecting an IR draws its image-source paths up to this order (never above the run's image-source order)"}>
          <div>
          <RangeSlider
            label="Stored path order"
            help={help('paths_max_order')}
            modified={isModified('paths_max_order')}
            value={settings.paths_max_order ?? GA_ENGINE.PATHS_MAX_ORDER_DEFAULT}
            min={0}
            max={GA_ENGINE.PATHS_MAX_ORDER_MAX}
            step={1}
            onChange={(v) => onChange('paths_max_order', v)}
            disabled={disabled || !ca}
            defaultValue={GA_ENGINE.PATHS_MAX_ORDER_DEFAULT}
          />
          </div>
        </HoverTip>
        {settings.excluded_edges && settings.excluded_edges.length > 0 && (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onChange('excluded_edges', undefined)}
            className="cursor-pointer self-start text-xxs text-secondary-hover underline-offset-2 hover:underline disabled:cursor-not-allowed disabled:opacity-50"
          >
            Switch the {settings.excluded_edges.length} edge{settings.excluded_edges.length > 1 ? 's' : ''} switched off back on
          </button>
        )}

        {ambisonic && ca && (
          <div className="card-stack--tight">
            <RangeSlider
              label="Decay slopes"
              help={help('n_slopes')}
              modified={isModified('n_slopes')}
              value={settings.n_slopes ?? 1}
              min={1}
              max={GA_ENGINE.N_SLOPES_MAX}
              step={1}
              onChange={(v) => onChange('n_slopes', v)}
              disabled={disabled || tail === 'eyring' || tail === 'sabine'}
              defaultValue={1}
              hoverText="2 or more for coupled volumes (a room opening onto another); needs a ray-traced tail"
            />
            <ToggleField
              checked={settings.scattering_split ?? false}
              onChange={(v) => onChange('scattering_split', v)}
              label="Scattered early reflections"
              help={help('scattering_split')}
              modified={isModified('scattering_split')}
              disabled={disabled}
            />
          </div>
        )}

        {/* Air: absorption, then the custom temperature and humidity that set it */}
        <div className="card-stack--tight">
          {airAbsorption}
          <ToggleField
            checked={customAir}
            onChange={(on) => on
              ? onChange('air_temperature', Math.min(Math.max(derivedTemperature, GA_ENGINE.AIR_TEMPERATURE_MIN_C), GA_ENGINE.AIR_TEMPERATURE_MAX_C))
              : onChangeMany({ air_temperature: null, air_humidity: undefined })}
            label="Custom air temperature"
            help={help('air_temperature')}
            badge={customAir ? undefined : `${derivedTemperature} °C from sound speed`}
            modified={isModified('air_temperature')}
            disabled={disabled || !ca}
          />
          {customAir && (
            <>
              <RangeSlider
                label="Temperature"
                unit="°C"
                value={settings.air_temperature ?? GA_ENGINE.AIR_TEMPERATURE_DEFAULT_C}
                min={GA_ENGINE.AIR_TEMPERATURE_MIN_C}
                max={GA_ENGINE.AIR_TEMPERATURE_MAX_C}
                step={0.5}
                onChange={(v) => onChange('air_temperature', v)}
                disabled={disabled || !ca}
                defaultValue={GA_ENGINE.AIR_TEMPERATURE_DEFAULT_C}
              />
              <RangeSlider
                label="Relative humidity"
                help={help('air_humidity')}
                unit="%"
                modified={isModified('air_humidity')}
                value={settings.air_humidity ?? GA_ENGINE.AIR_HUMIDITY_DEFAULT}
                min={0}
                max={100}
                step={1}
                onChange={(v) => onChange('air_humidity', v)}
                disabled={disabled || !ca}
                defaultValue={GA_ENGINE.AIR_HUMIDITY_DEFAULT}
                hoverText="Sets the air absorption (ISO 9613-1) together with the temperature"
              />
            </>
          )}
        </div>

        <RangeSlider
          label="Ray energy cut"
          help={help('ray_energy_threshold_db')}
          unit="dB"
          modified={isModified('ray_energy_threshold_db')}
          value={settings.ray_energy_threshold_db ?? GA_ENGINE.RAY_ENERGY_THRESHOLD_DB_DEFAULT}
          min={GA_ENGINE.RAY_ENERGY_THRESHOLD_DB_MIN}
          max={GA_ENGINE.RAY_ENERGY_THRESHOLD_DB_MAX}
          step={10}
          onChange={(v) => onChange('ray_energy_threshold_db', v)}
          disabled={disabled || !ca}
          defaultValue={GA_ENGINE.RAY_ENERGY_THRESHOLD_DB_DEFAULT}
          hoverText="A ray stops once it has lost this much energy. Lower is faster, but below about 100 dB the late decay can bend and T30 read long; 70 is pyroomacoustics' own."
        />

        <RangeSlider
          label="Seed"
          help={help('seed')}
          modified={isModified('seed')}
          value={settings.seed ?? GA_ENGINE.SEED_DEFAULT}
          min={0}
          max={GA_ENGINE.SEED_MAX}
          step={1}
          onChange={(v) => onChange('seed', v)}
          disabled={disabled || !ca}
          defaultValue={GA_ENGINE.SEED_DEFAULT}
          hoverText="Same seed, same result. Change it to see how much the ray tracing varies."
        />

        {additionalExtra}
      </CollapsibleGroup>
    </div>
  );
}
