/**
 * Turns an imported compas_acoustics simulation (`SimulationImportResult`) into what the app's stores hold: one
 * completed geometric card, the listeners and sound cards at its positions, the custom materials and the object
 * assignments. Pure: `apply-simulation-import.ts` writes it to the stores.
 *
 * Positions arrive in metres, Z up (the backend converted them): the frame of the model store and of every scene
 * position, so they are used as they are.
 *
 * Objects: a bundle object is the model object whose id equals its `external_id` (case kept: a .3dm import keeps the
 * Rhino object id), else the only model object of the same name (on the layer named by its `group`, when it has one).
 * Objects found neither way are reported as warnings.
 *
 * Ids: the card is `simimport_<import id>`, a listener `simimport_<import id start>_<receiver id>`, a sound card
 * `simimport-<import id start>-<source id>`. The card's IR mapping is keyed like every simulation card's: by the
 * source's position key (`computeSourceKey`) and the listener id, so the audio orchestrator finds the IR of any sound
 * that sits near an imported source.
 */

import type { PyroomAcousticsSimulationConfig } from '@/types/acoustics';
import type { ImpulseResponseMetadata, SourceReceiverIRMapping } from '@/types/audio';
import type { CustomMaterialInput } from '@/types/materials';
import type { ReceiverData } from '@/types/receiver';
import type { SoundscapeIRMetadata } from '@/types/soundscape';
import type {
  SimulationBundle,
  SimulationBundleMaterial,
  SimulationBundleObject,
  SimulationImportResult,
} from '@/types/simulationBundle';
import {
  CUSTOM_MATERIAL,
  PYROOMACOUSTICS_RAY_TRACING_N_RAYS,
  SIMULATION_IMPORT,
  SIMULATION_POSITION_MATCH_THRESHOLD,
} from '@/utils/constants';
import { computeSourceKey } from '@/utils/positionKey';

type CardSettings = PyroomAcousticsSimulationConfig['settings'];
type Point = [number, number, number];

const shortId = (importId: string): string => importId.slice(0, SIMULATION_IMPORT.ID_CHARS);

export const importedCardId = (importId: string): string => `${SIMULATION_IMPORT.CARD_ID_PREFIX}${importId}`;
export const importedReceiverId = (importId: string, receiverId: string): string =>
  `${SIMULATION_IMPORT.RECEIVER_ID_PREFIX}${shortId(importId)}_${receiverId}`;
export const importedSoundConfigId = (importId: string, sourceId: string): string =>
  `${SIMULATION_IMPORT.SOUND_CONFIG_ID_PREFIX}${shortId(importId)}-${sourceId}`;

// ─── Settings ────────────────────────────────────────────────────────────────

function readNumber(settings: Record<string, unknown>, key: string): number | undefined {
  const value = settings[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function readBoolean(settings: Record<string, unknown>, key: string): boolean | undefined {
  const value = settings[key];
  return typeof value === 'boolean' ? value : undefined;
}

function readDiffraction(settings: Record<string, unknown>): string | undefined {
  const value = settings.diffraction;
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'udfa' : 'off';
  return undefined;
}

/** The highest ambisonic order of the bundle: its settings' `sh_order`, else that of its responses. */
function ambisonicOrder(bundle: SimulationBundle): number {
  const fromSettings = readNumber(bundle.settings, 'sh_order');
  if (fromSettings !== undefined) return fromSettings;
  const orders = bundle.responses.map((r) => r.ambisonic_order ?? 0);
  return Math.max(SIMULATION_IMPORT.FOA_ORDER, ...orders);
}

/**
 * Card settings of an imported simulation (compas_acoustics engine), used when the card is run again in the app;
 * keys the bundle does not carry keep their defaults. A binaural export runs as an ambisonic card: the app renders
 * binaural from ambisonics. Null for a scene exported without a simulation (no method): the card keeps the defaults
 * of a new card.
 */
export function importedCardSettings(bundle: SimulationBundle): CardSettings | null {
  if (bundle.method === null) return null;
  const s = bundle.settings;
  const seed = readNumber(s, 'seed');
  const base = {
    max_order: readNumber(s, 'image_source_order') ?? SIMULATION_IMPORT.DEFAULT_MAX_ORDER,
    n_rays: readNumber(s, 'n_rays') ?? PYROOMACOUSTICS_RAY_TRACING_N_RAYS,
    parallel: false,
    enable_grid: false,
    engine: 'compas_acoustics',
    ...(seed !== undefined ? { seed } : {}),
  };
  if (bundle.method === 'mono') {
    return {
      ...base,
      simulation_mode: 'mono',
      ray_tracing: readBoolean(s, 'ray_tracing') ?? false,
      air_absorption: readBoolean(s, 'air_absorption') ?? false,
    };
  }
  const order = ambisonicOrder(bundle);
  const isHoa = order > SIMULATION_IMPORT.FOA_ORDER;
  const tail = typeof s.tail === 'string' ? s.tail : undefined;
  const diffraction = readDiffraction(s);
  return {
    ...base,
    simulation_mode: isHoa ? 'hoa' : 'foa',
    ...(isHoa ? { ambisonic_order: Math.min(order, SIMULATION_IMPORT.MAX_HOA_ORDER) } : {}),
    ray_tracing: true,
    air_absorption: readBoolean(s, 'air_absorption') ?? false,
    ...(tail !== undefined ? { tail } : {}),
    ...(diffraction !== undefined ? { diffraction } : {}),
  };
}

// ─── Materials ───────────────────────────────────────────────────────────────

/** `values` per band of `freqs` at the custom-material bands (log-frequency interpolation, flat beyond the ends). */
function resampleCoeffs(values: number[], freqs: number[]): number[] {
  const bands = CUSTOM_MATERIAL.CENTER_FREQS;
  if (values.length === 0 || values.length !== freqs.length) return bands.map(() => CUSTOM_MATERIAL.DEFAULT_COEFF);
  const pairs = freqs.map((f, i) => [Math.log2(f), values[i]] as const).sort((a, b) => a[0] - b[0]);
  const clamp = (v: number) => Math.min(CUSTOM_MATERIAL.COEFF_MAX, Math.max(CUSTOM_MATERIAL.COEFF_MIN, v));
  return bands.map((band) => {
    const x = Math.log2(band);
    const first = pairs[0];
    const last = pairs[pairs.length - 1];
    if (x <= first[0]) return clamp(first[1]);
    if (x >= last[0]) return clamp(last[1]);
    const upper = pairs.findIndex((p) => p[0] >= x);
    const [x0, y0] = pairs[upper - 1];
    const [x1, y1] = pairs[upper];
    return clamp(x1 === x0 ? y1 : y0 + ((y1 - y0) * (x - x0)) / (x1 - x0));
  });
}

/** Library entry for a material of the bundle. */
export function importedMaterialInput(material: SimulationBundleMaterial, bands: number[]): CustomMaterialInput {
  return {
    name: material.name.slice(0, CUSTOM_MATERIAL.NAME_MAX_LEN),
    description: SIMULATION_IMPORT.RESULTS_TEXT,
    coeffs: resampleCoeffs(material.absorption, bands),
  };
}

/** Materials that objects of the bundle use (the ones to create in the library). */
export function materialsInUse(bundle: SimulationBundle): SimulationBundleMaterial[] {
  const used = new Set(bundle.objects.map((o) => o.material).filter((m): m is string => m !== null));
  return bundle.materials.filter((m) => used.has(m.name));
}

/** One number per object for the card: the mean of the material's scattering over its bands; null without any. */
function meanScattering(material: SimulationBundleMaterial | undefined): number | null {
  const values = material?.scattering ?? [];
  return values.length > 0 ? values.reduce((a, b) => a + b, 0) / values.length : null;
}

// ─── Objects ─────────────────────────────────────────────────────────────────

/** What the matching needs of a model object and a layer (`ModelObject`, `ModelLayer` of the manifest). */
export interface ModelObjectRef {
  id: string;
  name: string;
  layer: string;
}

export interface ModelLayerRef {
  id: string;
  name: string;
  path: string;
}

export interface ObjectMatch {
  /** Bundle object id -> model object id. */
  modelIdByObject: Map<string, string>;
  /** Objects with a material that no model object matches. */
  unmatched: SimulationBundleObject[];
}

/**
 * Model object of each bundle object that has a material: by `external_id`, else by a unique name (and layer). Objects
 * without a material are not looked for: nothing is assigned to them.
 */
export function matchObjects(
  bundle: SimulationBundle,
  objects: readonly ModelObjectRef[],
  layers: readonly ModelLayerRef[],
): ObjectMatch {
  const ids = new Set(objects.map((o) => o.id));
  const byName = new Map<string, ModelObjectRef[]>();
  for (const object of objects) {
    if (!object.name) continue;
    const list = byName.get(object.name);
    if (list) list.push(object);
    else byName.set(object.name, [object]);
  }
  const layerById = new Map(layers.map((l) => [l.id, l] as const));
  const onLayer = (object: ModelObjectRef, group: string) => {
    const layer = layerById.get(object.layer);
    return layer !== undefined && (layer.name === group || layer.path === group);
  };

  const modelIdByObject = new Map<string, string>();
  const unmatched: SimulationBundleObject[] = [];
  for (const object of bundle.objects) {
    if (object.material === null) continue;
    if (object.external_id !== null && ids.has(object.external_id)) {
      modelIdByObject.set(object.id, object.external_id);
      continue;
    }
    const named = object.name ? byName.get(object.name) ?? [] : [];
    const candidates = object.group ? named.filter((o) => onLayer(o, object.group as string)) : named;
    if (candidates.length === 1) modelIdByObject.set(object.id, candidates[0].id);
    else unmatched.push(object);
  }
  return { modelIdByObject, unmatched };
}

/** Model object id -> material id and model object id -> scattering of the card. */
export function importedAssignments(
  bundle: SimulationBundle,
  modelIdByObject: ReadonlyMap<string, string>,
  materialIdByName: ReadonlyMap<string, string>,
): { materials: Record<string, string>; scattering: Record<string, number> } {
  const byName = new Map(bundle.materials.map((m) => [m.name, m] as const));
  const materials: Record<string, string> = {};
  const scattering: Record<string, number> = {};
  for (const object of bundle.objects) {
    const modelId = modelIdByObject.get(object.id);
    const materialId = object.material === null ? undefined : materialIdByName.get(object.material);
    if (modelId === undefined || materialId === undefined) continue;
    materials[modelId] = materialId;
    const value = meanScattering(byName.get(object.material as string));
    if (value !== null) scattering[modelId] = value;
  }
  return { materials, scattering };
}

/** The warning about objects not found in the model, or null when every object was found. */
export function unmatchedObjectsWarning(unmatched: readonly SimulationBundleObject[], hasModel: boolean): string | null {
  if (unmatched.length === 0) return null;
  if (!hasModel) return 'The project has no model, so the materials of the simulation are not assigned to objects.';
  const names = unmatched.slice(0, SIMULATION_IMPORT.WARNING_NAMES_MAX).map((o) => o.name || o.id);
  const more = unmatched.length - names.length;
  return `${unmatched.length} object(s) of the simulation were not found in the model (${names.join(', ')}`
    + `${more > 0 ? ` and ${more} more` : ''}): their materials are not assigned. Export from geometry referenced `
    + 'from the Rhino file this project was made from, or give the objects unique names.';
}

// ─── Listeners and sound cards ───────────────────────────────────────────────

export function importedListeners(result: SimulationImportResult): ReceiverData[] {
  return result.bundle.receivers.map((r) => ({
    id: importedReceiverId(result.import_id, r.id),
    name: r.name || r.id,
    position: [...r.position] as Point,
  }));
}

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Sound cards (without audio) at the imported sources: identity, name and position. A source that already has a
 * sound within `SIMULATION_POSITION_MATCH_THRESHOLD` gets none: that sound plays its IRs.
 */
export function importedSoundCards(
  result: SimulationImportResult,
  soundPositions: readonly Point[],
): Array<{ config_id: string; display_name: string; position: Point }> {
  return result.bundle.sources
    .filter((s) => !soundPositions.some((p) => distance(p, s.position) <= SIMULATION_POSITION_MATCH_THRESHOLD))
    .map((s) => ({
      config_id: importedSoundConfigId(result.import_id, s.id),
      display_name: s.name || s.id,
      position: [...s.position] as Point,
    }));
}

// ─── Impulse responses ───────────────────────────────────────────────────────

function irFormat(channels: number): ImpulseResponseMetadata['format'] {
  if (channels === 1) return 'mono';
  if (channels === 2) return 'binaural';
  if (channels === 4) return 'foa';
  if (channels === 9) return 'soa';
  return 'toa';
}

/** In-memory IR object of persisted metadata: both key spellings, as `soundscape-serializer` builds them. */
function toIRMetadata(ir: SoundscapeIRMetadata): ImpulseResponseMetadata {
  const ambisonic = ir.channels > 2;
  return {
    id: ir.id,
    url: ir.url,
    name: ir.name,
    format: irFormat(ir.channels),
    channels: ir.channels,
    originalChannels: ir.original_channels,
    sampleRate: ir.sample_rate,
    duration: ir.duration,
    fileSize: ir.file_size,
    ...(ir.peak_amplitude !== undefined && ir.peak_amplitude !== null
      ? { peakAmplitude: ir.peak_amplitude, peak_amplitude: ir.peak_amplitude } : {}),
    ...(ir.acoustic_parameters ? { acoustic_parameters: ir.acoustic_parameters, acousticParameters: ir.acoustic_parameters } : {}),
    ...(ir.acoustic_parameters_bands ? { acoustic_parameters_bands: ir.acoustic_parameters_bands } : {}),
    ...(ambisonic ? { normalizationConvention: 'SN3D' as const, channelOrdering: 'AmbiX' as const } : {}),
  };
}

// ─── The card ────────────────────────────────────────────────────────────────

export interface ImportedCardFields {
  display_name: string;
  /** Absent: the new card's defaults stay. */
  settings?: CardSettings;
  speckleMaterialAssignments: Record<string, string>;
  speckleScatteringAssignments: Record<string, number>;
  state: 'completed' | 'before-simulation';
  isRunning: false;
  progress: number;
  status: string;
  error: null;
  simulationResults: string | null;
  importedIRIds?: string[];
  importedIRMetadata?: ImpulseResponseMetadata;
  sourceReceiverIRMapping?: SourceReceiverIRMapping;
  completedAt?: number;
  simulationPositions?: {
    sources: Record<string, Point>;
    receivers: Record<string, Point>;
    soundToPosKey: Record<string, string>;
  };
}

/** The card's IR mapping: source position key -> listener id -> IR, and a warning per source that shares a key. */
export function importedMapping(result: SimulationImportResult): {
  mapping: SourceReceiverIRMapping;
  importedIRIds: string[];
  warnings: string[];
} {
  const keyOf = new Map(result.bundle.sources.map((s) => [s.id, computeSourceKey(s.position)] as const));
  const ownerOfKey = new Map<string, string>();
  const shadowed = new Set<string>();
  for (const s of result.bundle.sources) {
    const key = keyOf.get(s.id) as string;
    if (ownerOfKey.has(key)) shadowed.add(s.id);
    else ownerOfKey.set(key, s.id);
  }
  const mapping: SourceReceiverIRMapping = {};
  const importedIRIds: string[] = [];
  for (const { source_id, receiver_id, ir } of result.irs) {
    const key = keyOf.get(source_id);
    if (key === undefined || shadowed.has(source_id)) continue;
    (mapping[key] ??= {})[importedReceiverId(result.import_id, receiver_id)] = toIRMetadata(ir);
    importedIRIds.push(ir.id);
  }
  const warnings = [...shadowed].map((id) => {
    const source = result.bundle.sources.find((s) => s.id === id);
    return `The source ${source?.name || id} is closer than ${SIMULATION_POSITION_MATCH_THRESHOLD} m to another `
      + 'source of the simulation: its impulse responses are not used.';
  });
  return { mapping, importedIRIds, warnings };
}

/**
 * Everything an imported simulation writes on its card. With IRs the card is completed and holds them; without (the
 * bundle carried settings only) it is ready to run.
 */
export function importedCardFields(
  result: SimulationImportResult,
  assignments: { materials: Record<string, string>; scattering: Record<string, number> },
  resultsText: string,
  now: number,
): { fields: ImportedCardFields; warnings: string[] } {
  const { bundle } = result;
  const settings = importedCardSettings(bundle);
  const common = {
    display_name: bundle.name || result.file_name.replace(/\.zip$/i, ''),
    ...(settings ? { settings } : {}),
    speckleMaterialAssignments: assignments.materials,
    speckleScatteringAssignments: assignments.scattering,
    isRunning: false as const,
    error: null,
  };
  const { mapping, importedIRIds, warnings } = importedMapping(result);
  if (importedIRIds.length === 0) {
    return {
      fields: { ...common, state: 'before-simulation', progress: 0, status: 'Idle', simulationResults: null },
      warnings,
    };
  }

  const sources: Record<string, Point> = {};
  for (const s of bundle.sources) sources[computeSourceKey(s.position)] ??= [...s.position] as Point;
  const receivers = Object.fromEntries(
    bundle.receivers.map((r) => [importedReceiverId(result.import_id, r.id), [...r.position] as Point]),
  );
  const soundToPosKey = Object.fromEntries(
    bundle.sources.map((s) => [importedSoundConfigId(result.import_id, s.id), computeSourceKey(s.position)] as const),
  );
  const firstIR = Object.values(Object.values(mapping)[0])[0];
  const summary = `${SIMULATION_IMPORT.RESULTS_TEXT}: ${importedIRIds.length} impulse responses `
    + `(${bundle.method}, ${bundle.sampling_rate} Hz)`;
  return {
    fields: {
      ...common,
      state: 'completed',
      progress: 100,
      status: 'Complete!',
      completedAt: now,
      simulationResults: resultsText ? `${summary}\n${resultsText}` : summary,
      importedIRIds,
      importedIRMetadata: firstIR,
      sourceReceiverIRMapping: mapping,
      simulationPositions: { sources, receivers, soundToPosKey },
    },
    warnings,
  };
}
