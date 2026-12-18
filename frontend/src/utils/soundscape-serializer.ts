/**
 * Soundscape Serializer
 *
 * Converts between runtime types (SoundGenerationConfig, SoundEvent) and
 * the serializable types used for Speckle/local persistence.
 */

import type { HybridSettings } from '@/types/acoustics';
import { restoreHybridSettings } from '@/lib/acoustics/hybrid';
import type { SoundGenerationConfig, SoundEvent, ReceiverData, SimulationConfig } from '@/types';
import type { ResonanceSimulationConfig } from '@/types/acoustics';
import type {
  ScenePayload,
  SoundscapeSoundConfig,
  SoundscapeSoundEvent,
  SoundscapeGlobalSettings,
  SoundscapeData,
  SoundscapeReceiver,
  SoundscapeGridListener,
  SoundscapeSimulationConfig,
  SoundscapeSimulationSettings,
  SoundscapeIRMetadata,
  SerializedAnalysisConfig,
  AnalysisState,
  SoundscapeIterationLink,
  SoundscapeAcousticSelection,
  SoundscapeObjectVisibility,
} from '@/types/soundscape';
import type { SavedObjectVisibility } from '@/types/card';
import type { SimulationAcousticSelection } from '@/types/acoustics';
import type { GridListenerData } from '@/types/receiver';
import type { SourceReceiverIRMapping, ResonanceAudioConfig, ClipVariationMode, ClipVariationOverride } from '@/types/audio';
import { defaultResonanceMaterials } from '@/lib/audio/utils/resonance-rooms';
import type { AnalysisConfig, AnalysisResult, TextPromptResult } from '@/types/analysis';
import { API_BASE_URL, AUDIO_PLAYBACK, PFFDTD, SCENE_DOCUMENT_VERSION, SCENE_EDIT, PYROOMACOUSTICS_DEFAULT_MAX_ORDER, PYROOMACOUSTICS_DEFAULT_PARALLEL, PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE } from '@/utils/constants';
import { dbAToLegacyDbfs, legacyDbfsToDbA } from '@/lib/audio/utils/calibrated-level';
import { isGlobalSoundCategory } from '@/lib/audio/utils/global-source';
import type { PffdtdFreeMode, PffdtdSettings } from '@/types/pffdtd';
import { newConfigId } from '@/utils/config-id';
import { pickGeometricEngineSettings } from '@/lib/acoustics/geometric-engine';
import { parseAuthoredSeconds } from '@/lib/audio/utils/timeline-utils';
import { captureGenerationSignature } from '@/utils/generationSignature';
import { sceneScenarioIds } from '@/utils/sceneZones';
import { customMaterialRecordsFor, useCustomMaterialStore } from '@/store/customMaterialStore';
import { directivityRecordsFor, isLibraryDirectivityId, useDirectivityStore } from '@/store/directivityStore';
import type { SoundDirectivity } from '@/types/directivity';

/** Plain copy of a sound directivity (omits an omni / missing one). */
function serializeDirectivity(d: SoundDirectivity | undefined): SoundDirectivity | undefined {
  if (!d || !d.id || d.id === 'omni') return undefined;
  return { id: d.id, yaw: d.yaw ?? 0, pitch: d.pitch ?? 0, roll: d.roll ?? 0 };
}

/** A saved simulation offset when it is a finite, non-zero 3-vector; anything else means none. */
function restoreSimulationOffset(raw: number[] | undefined): [number, number, number] | undefined {
  if (!Array.isArray(raw) || raw.length < 3) return undefined;
  const offset: [number, number, number] = [raw[0], raw[1], raw[2]];
  if (!offset.every(Number.isFinite) || offset.every((v) => v === 0)) return undefined;
  return offset;
}

const PFFDTD_FREE_MODES: readonly PffdtdFreeMode[] = ['off', 'listener', 'source'];

function isPffdtdFreeMode(v: string | null | undefined): v is PffdtdFreeMode {
  return PFFDTD_FREE_MODES.includes(v as PffdtdFreeMode);
}

/** Wave-based (PFFDTD) card settings → saved settings (no pyroomacoustics fields). */
function serializePffdtdSettings(s: PffdtdSettings): SoundscapeSimulationSettings {
  return {
    simulation_mode: s.simulation_mode,
    air_absorption: s.air_absorption,
    fmax: s.fmax,
    ppw: s.ppw,
    // null (from the room's decay) is left out, as on the hybrid card
    ...(s.duration === null ? {} : { duration: s.duration }),
    precision: s.precision,
    free_mode: s.free_mode,
    free_grid_spacing: s.free_grid_spacing,
  };
}

/** Saved settings → wave-based card settings (defaults fill fields missing on older saves). */
/** Hybrid card settings as saved (null wave length = from the room, left out). */
function serializeHybridSettings(s: HybridSettings): SoundscapeSimulationSettings {
  const { duration, ...rest } = s;
  return { ...rest, ...(duration === null ? {} : { duration }) };
}

function restorePffdtdSettings(s: SoundscapeSimulationSettings | undefined): PffdtdSettings {
  return {
    simulation_mode: s?.simulation_mode ?? PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE,
    air_absorption: s?.air_absorption ?? PFFDTD.DEFAULT_AIR_ABSORPTION,
    fmax: s?.fmax ?? PFFDTD.DEFAULT_FMAX,
    ppw: s?.ppw ?? PFFDTD.DEFAULT_PPW,
    // a number = the length the user set (every save before the toggle); absent = from the room's decay
    duration: typeof s?.duration === 'number'
      ? Math.min(Math.max(s.duration, PFFDTD.DURATION_MIN), PFFDTD.DURATION_MAX)
      : null,
    // saves from before the setting ran in double
    precision: s?.precision === 'single' ? 'single' : s ? 'double' : PFFDTD.DEFAULT_PRECISION,
    free_mode: isPffdtdFreeMode(s?.free_mode) ? s.free_mode : PFFDTD.DEFAULT_FREE_MODE,
    free_grid_spacing: s?.free_grid_spacing ?? PFFDTD.FREE_GRID_SPACING_DEFAULT,
  };
}

/**
 * Card types that no longer exist, and the one a saved card of that type becomes. A 'library' card (a sound searched in the removed sound library) was
 * an upload in disguise: its audio was copied into the project, so it restores as an upload card holding that clip.
 */
const REMOVED_CARD_TYPES: Readonly<Record<string, SoundGenerationConfig['type']>> = { library: 'upload' };

function restoreCardType(type: string | undefined): SoundGenerationConfig['type'] {
  // Own keys only: `in` would also match Object.prototype names such as "constructor".
  if (type && Object.prototype.hasOwnProperty.call(REMOVED_CARD_TYPES, type)) return REMOVED_CARD_TYPES[type];
  return type as SoundGenerationConfig['type'];
}

/**
 * Coerce a persisted schedule to numbers. The backend `SoundscapeSoundEvent`
 * schema requires `list[float]`, but a stale localStorage / legacy payload can
 * carry `MM:SS` strings or numeric strings that would otherwise fail save
 * validation ("Input should be a valid number"). `MM:SS` is parsed, numbers and
 * numeric strings pass through; anything unparseable is dropped.
 */
function toNumericTimestamps(ts: unknown): number[] | undefined {
  if (!Array.isArray(ts) || ts.length === 0) return undefined;
  const out: number[] = [];
  for (const v of ts) {
    const n = parseAuthoredSeconds(v);
    if (!Number.isFinite(n)) continue;
    out.push(n);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * Extract the filename from a sound URL path.
 * e.g. "http://localhost:8000/static/sounds/generated/foo.wav" -> "foo.wav"
 *      "/static/sounds/generated/foo.wav" -> "foo.wav"
 *      "blob:http://..." -> "" (blob URLs can't be resolved to filenames)
 */
function extractFilename(url: string): string {
  if (!url || url.startsWith('blob:')) return '';
  try {
    // Handle full URLs
    const urlObj = new URL(url, API_BASE_URL);
    const pathname = urlObj.pathname;
    return pathname.split('/').pop() || '';
  } catch {
    // Fallback: just split by /
    return url.split('/').pop() || '';
  }
}

/** Runtime acoustic-region selection → persisted (snake_case) shape. */
function serializeAcousticSelection(
  sel: SimulationAcousticSelection | null | undefined,
): SoundscapeAcousticSelection | undefined {
  if (!sel) return undefined;
  return {
    node_ids: sel.nodeIds,
    node_names: sel.nodeNames,
    geometry_ids: sel.geometryIds,
    is_whole_model: sel.isWholeModel,
    auto_detected: sel.autoDetected,
  };
}

/** Persisted acoustic-region selection → runtime (camelCase) shape. */
function deserializeAcousticSelection(
  saved: SoundscapeAcousticSelection | null | undefined,
): SimulationAcousticSelection | undefined {
  if (!saved) return undefined;
  return {
    nodeIds: saved.node_ids ?? [],
    nodeNames: saved.node_names ?? [],
    geometryIds: saved.geometry_ids ?? [],
    isWholeModel: !!saved.is_whole_model,
    autoDetected: !!saved.auto_detected,
  };
}

/** Runtime saved Object Explorer view → persisted (snake_case) shape. */
export function serializeObjectVisibility(
  v: SavedObjectVisibility | null | undefined,
): SoundscapeObjectVisibility | undefined {
  if (!v) return undefined;
  return {
    hidden_ids: [...v.hiddenIds],
    isolated_ids: [...v.isolatedIds],
    excluded_ids: [...v.excludedIds],
  };
}

/** Persisted saved Object Explorer view → runtime (camelCase) shape. */
export function deserializeObjectVisibility(
  saved: SoundscapeObjectVisibility | null | undefined,
): SavedObjectVisibility | undefined {
  if (!saved) return undefined;
  return {
    hiddenIds: [...(saved.hidden_ids ?? [])],
    isolatedIds: [...(saved.isolated_ids ?? [])],
    excludedIds: [...(saved.excluded_ids ?? [])],
  };
}

/**
 * Get a list of sound events that have blob URLs (need server upload before save).
 * These are user-uploaded audio and other blob sounds that only exist in browser memory.
 */
/**
 * Earlier saves dropped a card's entities on load whenever the entity id started
 * with a letter (see the entities restore in restoreSoundscapeState), while its
 * sound events kept entity_index — the card still shows as linked but has no
 * object, so nothing is colored or followed. A real detach clears entity_index
 * (handleDetachSoundFromEntity), so a card with entity-linked sounds and no
 * entities lost them: restore them from the scenario object ids it was built
 * with. Returns the number of repaired cards.
 */
function repairDroppedEntityLinks(configs: SoundGenerationConfig[], events: SoundEvent[]): number {
  const linkedCards = new Set<number>();
  for (const event of events) {
    if (event.entity_index === undefined || event.prompt_index === undefined) continue;
    linkedCards.add(event.prompt_index >= 10000 ? Math.floor(event.prompt_index / 10000) : event.prompt_index);
  }
  let repaired = 0;
  linkedCards.forEach((cardIndex) => {
    const config = configs[cardIndex];
    if (!config || config.entities?.length) return;
    const objectIds = config.orchestrateMeta?.allObjectIds?.length
      ? config.orchestrateMeta.allObjectIds
      : config.scenarioSource?.objectsInvolved;
    if (!objectIds?.length) return;
    configs[cardIndex] = {
      ...config,
      entities: objectIds.map((id, index) => ({ id, nodeId: id, index })),
    };
    repaired++;
  });
  return repaired;
}

export function getBlobUrlSounds(soundEvents: SoundEvent[]): SoundEvent[] {
  return soundEvents.filter(
    (event) => event.url && event.url.startsWith('blob:')
  );
}

/** Group mute / solo / fader of the save, keyed `sceneGroupKey(sceneId, groupId)`; each written only when non-empty. */
interface SceneGroupMixSave {
  mutedSceneGroups: string[];
  soloedSceneGroups: string[];
  sceneGroupVolumesDb: Record<string, number>;
}

/** The objects a card is linked to, by object id, with each entity's index in the card (its position when unset). */
function linkedEntities(
  config: SoundGenerationConfig,
): { objectId: string; index: number; name?: string; layer?: string }[] | undefined {
  if (!config.entities?.length) return undefined;
  return config.entities.flatMap((e, i) => {
    const objectId = typeof e.id === 'string' && e.id ? e.id : e.nodeId;
    return objectId ? [{ objectId, index: typeof e.index === 'number' ? e.index : i, name: e.name, layer: e.layer }] : [];
  });
}

/** Legacy dBFS value written next to a dB(A) level (undefined stays undefined). */
function legacyDbfs(levelDbA: number | undefined): number | undefined {
  return levelDbA === undefined ? undefined : dbAToLegacyDbfs(levelDbA);
}

/** Saved level in dB(A) at 1 m: the new field, else the legacy dBFS field + 98. */
function savedLevelDbA(levelDbA: number | null | undefined, legacyDbfsLevel: number | null | undefined): number | undefined {
  if (levelDbA != null) return levelDbA;
  return legacyDbfsLevel != null ? legacyDbfsToDbA(legacyDbfsLevel) : undefined;
}

/**
 * Build a save payload from the current runtime state.
 *
 * @param projectId - Project id
 * @param modelName - Display name for the model
 * @param soundConfigs - Current SoundGenerationConfig array
 * @param soundscapeData - Current SoundEvent array (generated sounds in 3D)
 * @param globalSettings - Global generation settings
 * @returns Payload for PUT /api/projects/{id}/scene
 */
export function buildSoundscapeSavePayload(
  projectId: string,
  modelName: string,
  soundConfigs: SoundGenerationConfig[],
  soundscapeData: SoundEvent[],
  globalSettings: {
    duration: number;
    steps: number;
    negativePrompt: string;
    audioModel: string;
    ttsModel?: string;
    orchestrateSoundsEnabled?: boolean;
    /** Scene listening gain on the master bus (dB). */
    listeningGainDb?: number;
  },
  /** User-adjusted levels (dB(A) at 1 m) keyed by sound ID (from audioControls) */
  soundVolumes?: Record<string, number>,
  /** Server filenames for blob-URL sounds (uploaded via upload-audio endpoint) */
  uploadedFilenames?: Record<string, string>,
  /** Receiver positions to persist */
  receivers?: ReceiverData[],
  /** Grid listener configurations to persist */
  gridListeners?: GridListenerData[],
  /** Currently selected receiver ID */
  selectedReceiverId?: string | null,
  /** Simulation configurations to persist */
  simulationConfigs?: SimulationConfig[],
  /** Active simulation tab index */
  activeSimulationIndex?: number | null,
  /** @deprecated Legacy global Resonance config — no longer written. Kept so callers do not shift positional args. */
  _resonanceAudioConfig?: ResonanceAudioConfig,
  /** Per-track explicit timestamps (seconds) keyed by sound ID (from audioControls) */
  soundTimestamps?: Record<string, number[]>,
  /** Per-iteration variant/entity links keyed by `${soundId}-${iterationIndex}` (from audioControls) */
  iterationLinks?: Record<string, { variantIndex?: number; entityNodeId?: string; entityPosition?: [number, number, number]; entityIndex?: number }>,
  /** Sound IDs currently muted in the DAW timeline (from audioControls) */
  mutedSounds?: string[],
  /** Variant sound IDs of every soloed DAW track (from audioControls) */
  soloedSounds?: string[],
  /** Solver-excluded iteration indices per sound ID (from audioControls) */
  excludedIterations?: Record<string, number[]>,
  /** Reason per excluded iteration, keyed `${soundId}-${iterationIndex}` (from audioControls) */
  exclusionReasons?: Record<string, string>,
  /** Per-clip DAW trim overrides, keyed `${soundId}-${iterationIndex}` (from audioControls) */
  iterationTrims?: Record<string, { start: number; end: number }>,
  /** Live acoustic region of the model (from acousticLayerStore) */
  acousticRegion?: SimulationAcousticSelection | null,
  /** Group mute / solo / fader, keyed `sceneGroupKey(sceneId, groupId)` (from audioControls) */
  sceneGroupMix?: SceneGroupMixSave,
): ScenePayload {
  // Map runtime configs to serializable configs
  const serializedConfigs: SoundscapeSoundConfig[] = soundConfigs.map(
    (config, index) => {
      return {
      index,
      config_id: config.config_id || undefined,
      prompt: config.prompt || '',
      type: config.type || undefined,
      duration: config.duration,
      display_name: config.display_name || undefined,
      // dB(A) at 1 m, and the legacy dBFS level so an older build still plays the scene.
      level_dba: config.level_dba,
      dbfs: legacyDbfs(config.level_dba),
      interval_seconds: config.interval_seconds,
      // A link is the linked objects' ids (the model's object ids) and, aligned with them, each entity's
      // index in the card, which the card's sound events point at with entity_index.
      entity_indices: linkedEntities(config)?.map((e) => e.index),
      entity_node_ids: linkedEntities(config)?.map((e) => e.objectId),
      entity_meta: linkedEntities(config)?.map((e) => ({ name: e.name, layer: e.layer })),
      seed_copies: config.seed_copies,
      steps: config.steps,
      parent_usage_original_index: (config as any).parentUsageOriginalIndex,
      // Parametric trigger links between sounds (re-baked/edited after load)
      orchestrate_meta: config.orchestrateMeta,
      category: (config as any).category || undefined,
      global_playback: config.global_playback,
      one_shot: config.one_shot || undefined,
      // Scenario pipeline reference for "incomplete" (pre-orchestrate) cards.
      scenario_source: (config as any).scenarioSource || undefined,
      // Manual override for a pending (not-yet-generated) non-entity sphere.
      // Persisted so the sphere keeps its authored position on save/load instead
      // of falling back to camera-front spiral placement.
      position: config.position ? [...config.position] : undefined,
      directivity: serializeDirectivity(config.directivity),
      voice_name: config.voice_name || undefined,
      voice_style: config.voice_style || undefined,
      // Unset = the Shared group (scenes saved before groups have none).
      scene_group_id: config.sceneGroupId || undefined,
    };
  });


      // Build a lookup: prompt_index → entity_node_ids[] (for event serialization)
      const configEntityNodeIds: Record<number, string> = {};
      serializedConfigs.forEach((c) => {
        // Use first entity_node_id for each config index (event matching only needs one)
        const firstId = c.entity_node_ids?.[0] || c.entity_node_id;
        if (firstId) configEntityNodeIds[c.index] = firstId;
      });

  // Map runtime sound events to serializable events and collect audio URLs
  const audioUrls: string[] = [];
  const serializedEvents: SoundscapeSoundEvent[] = soundscapeData.map(
    (event) => {
      // For blob URLs, use the pre-uploaded filename if available
      const uploadedFilename = uploadedFilenames?.[event.id];
      const filename = uploadedFilename || extractFilename(event.url);

      // Collect non-blob URLs for copying (server-side files)
      if (event.url && !event.url.startsWith('blob:')) {
        audioUrls.push(event.url);
      }
      if (event.fx_url && !event.fx_url.startsWith('blob:')) {
        audioUrls.push(event.fx_url);
      }

      // Merge the user's fader level from audioControls (overrides the event's own current_* field)
      const adjustedLevel = soundVolumes?.[event.id] ?? event.current_level_dba;

      // Stored per-track explicit schedule (only tracks that have been baked/edited
      // have an entry — untouched tracks re-derive their auto loop on load).
      // Always normalize to numbers: the backend schema requires list[float].
      const trackTimestamps = toNumericTimestamps(soundTimestamps?.[event.id]);

      // Resolve entity_node_id from the matching config (events only have entity_index)
      const eventEntityNodeId = event.prompt_index !== undefined
        ? configEntityNodeIds[event.prompt_index]
        : undefined;

      return {
        id: event.id,
        audio_filename: filename,
        position: event.position ? [...event.position] : [0, 0, 0],
        simulation_offset: event.simulation_offset ? [...event.simulation_offset] : undefined,
        display_name: event.display_name,
        prompt: event.prompt,
        prompt_index: event.prompt_index,
        config_id: event.config_id || undefined,
        // A level still read from a legacy dBFS field (its A correction not applied yet) is saved as that
        // dBFS only, so the next load converts and marks it again instead of losing the one-time shift.
        level_dba: event.level_from_dbfs ? undefined : event.level_dba,
        current_level_dba: event.level_from_dbfs ? undefined : adjustedLevel,
        volume_dbfs: legacyDbfs(event.level_dba),
        current_volume_dbfs: legacyDbfs(adjustedLevel),
        level_profile: event.level_profile
          ? { a_correction_db: event.level_profile.a_correction_db, octave_db: [...event.level_profile.octave_db] }
          : undefined,
        interval_seconds: event.interval_seconds,
        is_uploaded: event.isUploaded || false,
        entity_index: event.entity_index,
        entity_node_id: eventEntityNodeId,
        entity_indices: event.entity_indices,
        timestamps: trackTimestamps,
        category: (event as any).category || undefined,
        copy_index: (event as any).copy_index ?? undefined,
        fx: event.fx || undefined,
        fx_audio_filename: event.fx_url ? extractFilename(event.fx_url) : undefined,
        fx_enabled: event.fx_enabled || undefined,
        generated_signature: event.generated_signature || undefined,
        directivity: serializeDirectivity(event.directivity),
      };
    }
  );

  const settings: SoundscapeGlobalSettings = {
    duration: globalSettings.duration,
    steps: globalSettings.steps,
    negative_prompt: globalSettings.negativePrompt,
    audio_model: globalSettings.audioModel,
    tts_model: globalSettings.ttsModel,
    orchestrate_sounds_enabled: globalSettings.orchestrateSoundsEnabled ?? false,
    listening_gain_db: globalSettings.listeningGainDb,
  };

  // Serialize receivers (strip non-serializable mesh property)
  const serializedReceivers: SoundscapeReceiver[] = (receivers || []).map((r) => ({
    id: r.id,
    name: r.name,
    position: [...r.position],
    type: (r as any).type || undefined,
    yaw: r.yaw,
    pitch: r.pitch,
    roll: r.roll,
    orientation_saved: r.orientationSaved,
    focal_length: r.focalLength,
    hidden_for_simulation: r.hiddenForSimulation ?? false,
  }));

  // Serialize grid listeners (convert tuple points to plain arrays)
  const serializedGridListeners: SoundscapeGridListener[] = (gridListeners || []).map((g) => ({
    id: g.id,
    name: g.name,
    xSpacing: g.xSpacing,
    ySpacing: g.ySpacing,
    zOffset: g.zOffset,
    showListeners: g.showListeners,
    hiddenForSimulation: g.hiddenForSimulation,
    selectedObjectIds: [...g.selectedObjectIds],
    boundingBox: g.boundingBox
      ? { min: [...g.boundingBox.min], max: [...g.boundingBox.max] }
      : null,
    points: g.points.map((p) => [...p]),
    placementMode: g.placementMode ?? 'objects',
    drawnArea: g.drawnArea ?? null,
    pointOrientations: g.pointOrientations && Object.keys(g.pointOrientations).length > 0 ? { ...g.pointOrientations } : undefined,
  }));

  // Serialize simulation configs and collect IR URLs
  const irUrls: string[] = [];
  const serializedSimConfigs: SoundscapeSimulationConfig[] = [];

  for (const config of simulationConfigs || []) {
    if (
      config.type !== 'pyroomacoustics'
      && config.type !== 'pffdtd'
      && config.type !== 'hybrid'
      && config.type !== 'import-irs'
      && config.type !== 'resonance'
    ) continue;

    const pyConfig = config as any;

    // Resonance cards: per-card room (bounds + materials). Power state is not persisted.
    if (config.type === 'resonance') {
      const room = config.room;
      serializedSimConfigs.push({
        id: config.id,
        display_name: config.display_name || config.id,
        type: config.type,
        state: config.state,
        simulation_instance_id: config.simulationInstanceId,
        resonance_room: {
          bounds: room.bounds
            ? { min: [...room.bounds.min], max: [...room.bounds.max] }
            : null,
          materials: { ...room.materials },
        },
      });
      continue;
    }

    // Serialize source-receiver IR mapping and collect IR URLs
    let serializedMapping: Record<string, Record<string, SoundscapeIRMetadata>> | undefined;
    if (pyConfig.sourceReceiverIRMapping) {
      serializedMapping = {};
      const mapping = pyConfig.sourceReceiverIRMapping as SourceReceiverIRMapping;
      for (const [sourceId, receiverMap] of Object.entries(mapping)) {
        serializedMapping[sourceId] = {};
        for (const [receiverId, irMeta] of Object.entries(receiverMap)) {
          // Runtime IR metadata may use either camelCase (TS type) or
          // snake_case (raw backend JSON) — handle both gracefully
          const m = irMeta as any;
          const irUrl: string = m.url || '';
          const filename = extractFilename(irUrl);
          // Collect URL for backend copy
          if (irUrl && !irUrl.startsWith('blob:')) {
            irUrls.push(irUrl);
          }
          serializedMapping[sourceId][receiverId] = {
            id: m.id,
            url: irUrl,
            filename,
            name: m.name,
            format: m.format,
            channels: m.channels ?? 0,
            original_channels: m.originalChannels ?? m.original_channels ?? 0,
            sample_rate: m.sampleRate ?? m.sample_rate ?? 0,
            duration: m.duration ?? 0,
            file_size: m.fileSize ?? m.file_size ?? 0,
            normalization_convention: m.normalizationConvention ?? m.normalization_convention,
            channel_ordering: m.channelOrdering ?? m.channel_ordering,
            peak_amplitude: m.peakAmplitude ?? m.peak_amplitude,
            acoustic_parameters: m.acousticParameters ?? m.acoustic_parameters,
            acoustic_parameters_bands: m.acoustic_parameters_bands,
            speech_transfer: m.speech_transfer,
          };
        }
      }
    }

    // Extract Speckle material assignments from the config
    // These are stored in AcousticMaterialContext and passed through the config
    const speckleMaterialAssignments = pyConfig.speckleMaterialAssignments as Record<string, string> | undefined;
    const speckleLayerName = pyConfig.speckleLayerName as string | undefined;
    const speckleGeometryObjectIds = pyConfig.speckleGeometryObjectIds as string[] | undefined;
    const speckleScatteringAssignments = pyConfig.speckleScatteringAssignments as Record<string, number> | undefined;
    // Acoustic region the card was generated with — lets the Object Explorer warn
    // when the live region was re-assigned and offer to restore this one.
    const speckleAcousticSelection = pyConfig.speckleAcousticSelection as SimulationAcousticSelection | undefined;

    // Build receiver position map from the receivers array
    // This captures the authoritative dragged positions at save time
    const receiverPositions: Record<string, number[]> = {};
    if (serializedMapping && receivers) {
      // Collect all receiver IDs referenced in the IR mapping
      const referencedReceiverIds = new Set<string>();
      for (const receiverMap of Object.values(serializedMapping)) {
        for (const receiverId of Object.keys(receiverMap)) {
          referencedReceiverIds.add(receiverId);
        }
      }
      // Look up positions from the receivers array
      for (const r of receivers) {
        if (referencedReceiverIds.has(r.id)) {
          receiverPositions[r.id] = [...r.position];
        }
      }
    }

    // Capture simulation-time source/receiver positions (needed by the mismatch
    // "red" coloring to survive a page refresh). Unchanged by the `receivers`
    // array above — these are the exact positions recorded at simulation time.
    const simPositions = (pyConfig.simulationPositions as {
      sources?: Record<string, [number, number, number]>;
      receivers?: Record<string, [number, number, number]>;
      soundToPosKey?: Record<string, string>;
      sourceDirectivities?: Record<string, SoundDirectivity>;
      gridListeners?: Array<{
        id: string;
        name: string;
        xSpacing: number;
        ySpacing: number;
        zOffset: number;
        selectedObjectIds: string[];
        boundingBox: { min: [number, number, number]; max: [number, number, number] } | null;
        points: [number, number, number][];
      }>;
    } | undefined);

    serializedSimConfigs.push({
      id: config.id,
      display_name: config.display_name || config.id,
      type: config.type,
      state: config.state,
      simulation_instance_id: config.simulationInstanceId,
      settings: config.type === 'pffdtd'
        ? serializePffdtdSettings(config.settings)
        : config.type === 'hybrid'
        ? serializeHybridSettings(config.settings)
        : pyConfig.settings ? {
          max_order: pyConfig.settings.max_order,
          ray_tracing: pyConfig.settings.ray_tracing,
          air_absorption: pyConfig.settings.air_absorption,
          n_rays: pyConfig.settings.n_rays,
          parallel: pyConfig.settings.parallel,
          simulation_mode: pyConfig.settings.simulation_mode,
          enable_grid: pyConfig.settings.enable_grid,
          ...pickGeometricEngineSettings(pyConfig.settings),
        } : undefined,
      speckle_material_assignments: speckleMaterialAssignments,
      speckle_layer_name: speckleLayerName,
      speckle_geometry_object_ids: speckleGeometryObjectIds,
      speckle_scattering_assignments: speckleScatteringAssignments,
      speckle_acoustic_selection: serializeAcousticSelection(speckleAcousticSelection),
      saved_object_visibility: serializeObjectVisibility(config.savedObjectVisibility),
      simulated_revision: config.simulatedRevision,
      simulation_results: pyConfig.simulationResults,
      current_simulation_id: pyConfig.currentSimulationId,
      current_simulation_run_id: pyConfig.currentSimulationRunId,
      run_problems: config.type === 'pffdtd' && config.runProblems?.length ? config.runProblems : undefined,
      hybrid_info: config.type === 'hybrid' && config.hybridInfo ? config.hybridInfo : undefined,
      imported_ir_ids: pyConfig.importedIRIds,
      source_receiver_ir_mapping: serializedMapping,
      receiver_positions: Object.keys(receiverPositions).length > 0 ? receiverPositions : undefined,
      simulation_positions: simPositions
        ? {
            sources: Object.fromEntries(
              Object.entries(simPositions.sources ?? {}).map(([k, v]) => [k, [...v]])
            ),
            receivers: Object.fromEntries(
              Object.entries(simPositions.receivers ?? {}).map(([k, v]) => [k, [...v]])
            ),
            sound_to_pos_key: simPositions.soundToPosKey
              ? { ...simPositions.soundToPosKey }
              : undefined,
            source_directivities: simPositions.sourceDirectivities
              ? { ...simPositions.sourceDirectivities }
              : undefined,
            grid_listeners: simPositions.gridListeners
              ? simPositions.gridListeners.map((g) => ({
                  id: g.id,
                  name: g.name,
                  xSpacing: g.xSpacing,
                  ySpacing: g.ySpacing,
                  zOffset: g.zOffset,
                  selectedObjectIds: [...g.selectedObjectIds],
                  boundingBox: g.boundingBox
                    ? { min: [...g.boundingBox.min], max: [...g.boundingBox.max] }
                    : null,
                  points: g.points.map((p) => [...p]),
                }))
              : undefined,
          }
        : undefined,
      ir_gain: pyConfig.irGain ?? undefined,
      material_assignments_enabled: pyConfig.materialAssignmentsEnabled ?? undefined,
      ir_import_mode: (pyConfig as any).irImportMode ?? undefined,
    });
  }

  // Snapshot every custom material a card uses, so share-link visitors and imported
  // project files (and this soundscape after the material is edited/deleted) still resolve it.
  const customMaterials = customMaterialRecordsFor(
    serializedSimConfigs.flatMap((c) => Object.values(c.speckle_material_assignments ?? {})),
  );
  // Snapshot the library directivities any sound uses (their balloons are copied
  // next to the soundscape by the backend, see `directivity_ids`).
  const usedDirectivityIds = [
    ...serializedEvents.map((e) => e.directivity?.id),
    ...serializedConfigs.map((c) => c.directivity?.id),
  ].filter((id): id is string => isLibraryDirectivityId(id));
  const directivities = directivityRecordsFor(usedDirectivityIds);

  const soundscapePayload: SoundscapeData = {
    version: SCENE_DOCUMENT_VERSION.CURRENT,
    project_id: projectId,
    model_name: modelName,
    created_at: new Date().toISOString(),
    global_settings: settings,
    sound_configs: serializedConfigs,
    sound_events: serializedEvents,
    receivers: serializedReceivers.length > 0 ? serializedReceivers : undefined,
    grid_listeners: serializedGridListeners.length > 0 ? serializedGridListeners : undefined,
    selected_receiver_id: selectedReceiverId ?? undefined,
    simulation_configs: serializedSimConfigs.length > 0 ? serializedSimConfigs : undefined,
    active_simulation_index: activeSimulationIndex ?? undefined,
    acoustic_region: serializeAcousticSelection(acousticRegion),
    custom_materials: customMaterials.length > 0 ? customMaterials : undefined,
    directivities: directivities.length > 0 ? directivities : undefined,
    iteration_links: iterationLinks && Object.keys(iterationLinks).length > 0 ? iterationLinks : undefined,
    iteration_trims: iterationTrims && Object.keys(iterationTrims).length > 0 ? iterationTrims : undefined,
    muted_sounds: mutedSounds && mutedSounds.length > 0 ? mutedSounds : undefined,
    soloed_sounds: soloedSounds && soloedSounds.length > 0 ? soloedSounds : undefined,
    muted_scene_groups: sceneGroupMix?.mutedSceneGroups.length ? sceneGroupMix.mutedSceneGroups : undefined,
    soloed_scene_groups: sceneGroupMix?.soloedSceneGroups.length ? sceneGroupMix.soloedSceneGroups : undefined,
    scene_group_volumes_db: sceneGroupMix && Object.keys(sceneGroupMix.sceneGroupVolumesDb).length > 0
      ? sceneGroupMix.sceneGroupVolumesDb
      : undefined,
    excluded_iterations: excludedIterations && Object.keys(excludedIterations).length > 0 ? excludedIterations : undefined,
    exclusion_reasons: exclusionReasons && Object.keys(exclusionReasons).length > 0 ? exclusionReasons : undefined,
  };

  return {
    soundscape_data: soundscapePayload,
    audio_urls: audioUrls,
    ir_urls: irUrls,
  };
}

/**
 * Restore runtime state from loaded soundscape data.
 *
 * @param loadedData - SoundscapeData from the backend
 * @param audioBaseUrl - Base URL to prepend to audio filenames
 * @returns Objects ready to feed into useSoundGeneration setters
 */
export function restoreSoundscapeState(
  loadedData: SoundscapeData,
  audioBaseUrl: string,
  irBaseUrl?: string,
): {
  soundConfigs: SoundGenerationConfig[];
  soundEvents: SoundEvent[];
  soundVolumes: Record<string, number>;
  soundTimestamps: Record<string, number[]>;
  iterationLinks: Record<string, SoundscapeIterationLink>;
  iterationTrims: Record<string, { start: number; end: number }>;
  iterationVariations: Record<string, ClipVariationOverride>;
  soundVariationModes: Record<string, ClipVariationMode>;
  globalSettings: {
    duration: number;
    steps: number;
    negativePrompt: string;
    audioModel: string;
    ttsModel?: string;
    orchestrateSoundsEnabled: boolean;
    /** Scene listening gain (dB); 0 for scenes saved before it. */
    listeningGainDb: number;
  };
  receivers: ReceiverData[];
  gridListeners: GridListenerData[];
  selectedReceiverId: string | null;
  simulationConfigs: SimulationConfig[];
  activeSimulationIndex: number | null;
  resonanceAudioConfig: ResonanceAudioConfig | null;
  /** Saved acoustic region, or null for legacy saves (auto-detect / prompt instead). */
  acousticRegion: SimulationAcousticSelection | null;
  mutedSounds: string[];
  soloedSounds: string[];
  mutedSceneGroups: string[];
  soloedSceneGroups: string[];
  sceneGroupVolumesDb: Record<string, number>;
  excludedIterations: Record<string, number[]>;
  exclusionReasons: Record<string, string>;
} {
  // Normalize the base URL (remove trailing slash) — used for both event audio
  // URLs below and the clip re-attach pass after events are rebuilt.
  const baseUrl = (audioBaseUrl || '').replace(/\/$/, '');
  // A 1.0 scene (or one without a version) stored dBFS levels only.
  const savedWithDbfsLevels = (loadedData.version ?? SCENE_DOCUMENT_VERSION.DBFS_LEVELS) === SCENE_DOCUMENT_VERSION.DBFS_LEVELS;

  // Rebuild SoundGenerationConfig[] from saved configs
  const soundConfigs: SoundGenerationConfig[] = loadedData.sound_configs.map(
    (saved) => ({
      prompt: saved.prompt,
      // Preserve the saved identity; legacy payloads without one get a fresh id.
      config_id: saved.config_id || newConfigId(),
      duration: saved.duration,
      negative_prompt: loadedData.global_settings.negative_prompt || '',
      seed_copies: saved.seed_copies,
      steps: saved.steps,
      display_name: saved.display_name,
      level_dba: savedLevelDbA(saved.level_dba, saved.dbfs),
      interval_seconds: saved.interval_seconds,
      type: restoreCardType(saved.type),
      parentUsageOriginalIndex: (saved as any).parent_usage_original_index,
      orchestrateMeta: saved.orchestrate_meta as SoundGenerationConfig['orchestrateMeta'],
      category: saved.category,
      // A 1.0 background bed with the toggle unset played global (the default then): keep it global.
      global_playback: saved.global_playback
        ?? (savedWithDbfsLevels && isGlobalSoundCategory(saved.category) ? true : undefined),
      one_shot: saved.one_shot || undefined,
      scenarioSource: (saved as any).scenario_source as SoundGenerationConfig['scenarioSource'],
      // Manual override for a pending (not-yet-generated) non-entity sphere —
      // keeps its authored position after a refresh instead of camera-front.
      position: Array.isArray(saved.position) && saved.position.length >= 3
        ? [saved.position[0], saved.position[1], saved.position[2]] as [number, number, number]
        : undefined,
      directivity: serializeDirectivity(saved.directivity),
      // Older saves lack voice_name: fall back to the orchestrated / scenario voice.
      voice_name: saved.voice_name
        || (saved.orchestrate_meta as SoundGenerationConfig['orchestrateMeta'])?.voiceName
        || ((saved as any).scenario_source as SoundGenerationConfig['scenarioSource'])?.voiceName
        || undefined,
      voice_style: saved.voice_style || undefined,
      sceneGroupId: saved.scene_group_id || undefined,
      entity: undefined, // deprecated — use entities[] below
      entities: (() => {
        // entity_node_ids is the link's identity. Restore from it first: the saved
        // entity_indices are parseInt(id) with NaN dropped, so they are empty (or
        // misaligned) for any id that starts with a letter, and the link was lost.
        const nodeIds = (saved.entity_node_ids ?? []).filter(Boolean);
        if (nodeIds.length) {
          // Saves written before one object id stored parseInt(object id) here; such indices are positions.
          const savedIndices = saved.entity_indices;
          const indicesAligned = savedIndices?.length === nodeIds.length
            && !savedIndices.every((index, i) => index === parseInt(nodeIds[i], 10));
          return nodeIds.map((nodeId: string, i: number) => ({
            id: nodeId,
            nodeId,
            index: indicesAligned ? saved.entity_indices![i] : i,
            name: saved.entity_meta?.[i]?.name,
            layer: saved.entity_meta?.[i]?.layer,
          }));
        }
        // Older multi-entity saves without node ids: entity_indices[] array
        if (saved.entity_indices?.length) {
          return saved.entity_indices.map((idx: number, i: number) => ({
            id: saved.entity_node_ids?.[i] || String(idx),
            nodeId: saved.entity_node_ids?.[i],
            index: idx,
            name: saved.entity_meta?.[i]?.name,
            layer: saved.entity_meta?.[i]?.layer,
          }));
        }
        // Backward compat: old single entity_index format
        if (saved.entity_index != null) {
          return [{
            id: saved.entity_node_id || String(saved.entity_index),
            nodeId: saved.entity_node_id,
            index: saved.entity_index,
          }];
        }
        return undefined;
      })(),
    })
  );

  // Rebuild the user's fader levels (dB(A) at 1 m, keyed by sound ID)
  const soundVolumes: Record<string, number> = {};
  // Rebuild stored per-track schedules (keyed by sound ID). Only tracks that
  // were baked/edited have an entry — the rest stay "auto" and re-derive a
  // default loop from interval_seconds on load.
  const soundTimestamps: Record<string, number[]> = {};

  // Config index → config_id, used to backfill legacy events that predate
  // `config_id`. Speech-line events encode `cardIdx * 10000 + lineIdx`.
  const configIdByIndex = new Map<number, string>();
  loadedData.sound_configs.forEach((saved, i) => {
    if (saved.index != null) configIdByIndex.set(saved.index, soundConfigs[i]?.config_id ?? '');
  });
  const configIdForEventIndex = (pi: number | undefined): string | undefined => {
    if (pi == null) return undefined;
    const cardIdx = pi >= 10000 ? Math.floor(pi / 10000) : pi;
    return configIdByIndex.get(cardIdx) || undefined;
  };

  // config_id → card position. config_id is the authoritative link from a sound
  // to its card; prompt_index (card position) could go stale in saves written
  // before card reordering remapped it, so it is re-derived here.
  const cardIndexByConfigId = new Map<string, number>();
  soundConfigs.forEach((c, i) => {
    if (c.config_id) cardIndexByConfigId.set(c.config_id, i);
  });
  const cardIndexForEvent = (configId: string | undefined): number | undefined =>
    configId ? cardIndexByConfigId.get(configId) : undefined;
  let healedEventCount = 0;

  // Rebuild SoundEvent[] with resolved audio URLs
  // Include events with empty audio_filename (uploaded/sample sounds) —
  // they keep the card in "generated" state even though audio needs re-upload
  const soundEvents: SoundEvent[] = loadedData.sound_events.map((saved) => {
    const hasAudio = !!saved.audio_filename;
    const url = hasAudio ? `${baseUrl}/${saved.audio_filename}` : '';

    // Populate the user's fader levels from current_* fields
    const currentLevel = savedLevelDbA(saved.current_level_dba, saved.current_volume_dbfs);
    if (currentLevel !== undefined) {
      soundVolumes[saved.id] = currentLevel;
    }
    const restoredTs = toNumericTimestamps(saved.timestamps);
    if (restoredTs) {
      soundTimestamps[saved.id] = restoredTs;
    }

    // Heal a stale prompt_index from config_id (speech lines keep their
    // `cardIdx * 10000 + line` offset). A healed event also takes its card's
    // name: the card is the source of truth, and the stale event name belonged
    // to another card (auto-naming would otherwise copy it onto this card).
    const configId = saved.config_id || configIdForEventIndex(saved.prompt_index);
    const cardIdx = cardIndexForEvent(configId);
    let promptIndex = saved.prompt_index;
    let displayName = saved.display_name;
    if (cardIdx !== undefined && promptIndex != null) {
      const healed = promptIndex >= 10000 ? cardIdx * 10000 + (promptIndex % 10000) : cardIdx;
      if (healed !== promptIndex) {
        promptIndex = healed;
        displayName = soundConfigs[cardIdx].display_name || displayName;
        healedEventCount++;
      }
    }

    // Build the event — only include entity_index when it's a real number.
    // In JS, null !== undefined and the sphere manager checks
    // `entity_index === undefined` to decide whether to render a sphere.
    const event: SoundEvent = {
      id: saved.id,
      url,
      position: saved.position as [number, number, number],
      geometry: { vertices: [], faces: [] },
      display_name: displayName,
      prompt: saved.prompt,
      prompt_index: promptIndex,
      config_id: configId,
      level_dba: savedLevelDbA(saved.level_dba, saved.volume_dbfs),
      current_level_dba: currentLevel,
      interval_seconds: saved.interval_seconds,
      current_interval_seconds: saved.current_interval_seconds ?? undefined,
      isUploaded: saved.is_uploaded,
      category: (saved as any).category || undefined,
    };
    (event as any).copy_index = saved.copy_index ?? undefined;
    const restoredOffset = restoreSimulationOffset(saved.simulation_offset);
    if (restoredOffset) event.simulation_offset = restoredOffset;
    if (saved.fx) event.fx = saved.fx;
    if (saved.fx_enabled) event.fx_enabled = true;
    if (saved.level_profile) event.level_profile = saved.level_profile;
    // A level read from a legacy dBFS field lacks the A correction of its file: the level
    // profile adds it once measured (applyLevelProfile), so the sound keeps its balance.
    const levelFromDbfs = (saved.level_dba == null && saved.volume_dbfs != null)
      || (saved.current_level_dba == null && saved.current_volume_dbfs != null);
    if (levelFromDbfs && !saved.level_profile) event.level_from_dbfs = true;
    if (saved.generated_signature) event.generated_signature = saved.generated_signature;
    const restoredDirectivity = serializeDirectivity(saved.directivity);
    if (restoredDirectivity) event.directivity = restoredDirectivity;
    if (saved.fx_audio_filename) {
      event.fx_url = `${baseUrl}/${saved.fx_audio_filename}`;
    }

    // Only set entity_index when it's a real number (not null/undefined)
    // so that the sphere manager's `=== undefined` check works correctly
    if (saved.entity_index != null) {
      event.entity_index = saved.entity_index;
    }
    // Restore multi-entity indices
    if (saved.entity_indices?.length) {
      event.entity_indices = saved.entity_indices;
    } else if (saved.entity_index != null) {
      event.entity_indices = [saved.entity_index];
    }

    return event;
  });
  if (healedEventCount > 0) {
    console.warn(`[soundscape-load] re-linked ${healedEventCount} sound event(s) with a stale prompt_index to their card`);
  }

  const repairedEntityCards = repairDroppedEntityLinks(soundConfigs, soundEvents);
  if (repairedEntityCards > 0) {
    console.warn(`[soundscape-load] restored the linked objects of ${repairedEntityCards} card(s) from their scenario object ids`);
  }

  // ── Re-attach source clips for generated upload cards ─────────────────────
  // Blob URLs (the uploaded clip shown in the config UI) do not survive a page
  // refresh. When such a card was already generated, its audio is persisted
  // server-side as the sound event — reuse it as the config's clip so that
  // "Reset to configuration UI" shows the audio again instead of an empty
  // dropzone. sample-audio cards are skipped: their clip is the deterministic
  // bundled sample, reloaded after restore (rehydrateSampleAudioConfigs).
  (loadedData.sound_configs || []).forEach((savedConfig) => {
    if (restoreCardType(savedConfig.type) !== 'upload') return;
    const runtimeConfig = soundConfigs[savedConfig.index];
    if (!runtimeConfig || runtimeConfig.uploadedAudioUrl || runtimeConfig.uploadedAudioInfo) return;
    const clipEvent = (loadedData.sound_events || [])
      .filter(
        (se) =>
          (se.config_id || configIdForEventIndex(se.prompt_index)) === runtimeConfig.config_id &&
          !!se.audio_filename &&
          !String(se.id ?? '').startsWith('sed-'),
      )
      .sort((a, b) => (a.copy_index ?? 0) - (b.copy_index ?? 0))[0];
    if (!clipEvent?.audio_filename) return;
    const dotIdx = clipEvent.audio_filename.lastIndexOf('.');
    const ext = dotIdx >= 0 ? clipEvent.audio_filename.slice(dotIdx) : '.wav';
    runtimeConfig.uploadedAudioUrl = `${baseUrl}/${clipEvent.audio_filename}`;
    runtimeConfig.uploadedAudioInfo = {
      duration: 0,
      sample_rate: 0,
      num_samples: 0,
      channels: 'Mono',
      filename: clipEvent.display_name
        ? `${clipEvent.display_name}${ext}`
        : clipEvent.audio_filename,
    };
  });

  const globalSettings = {
    duration: loadedData.global_settings.duration,
    steps: loadedData.global_settings.steps,
    negativePrompt: loadedData.global_settings.negative_prompt,
    audioModel: loadedData.global_settings.audio_model,
    ttsModel: loadedData.global_settings.tts_model,
    orchestrateSoundsEnabled: (loadedData.global_settings as any).orchestrate_sounds_enabled ?? false,
    listeningGainDb: loadedData.global_settings.listening_gain_db ?? 0,
  };

  // Build authoritative receiver position map from simulation configs
  // (simulation data has the correct positions even if the receivers array is stale)
  const simReceiverPositions: Record<string, number[]> = {};
  for (const simConfig of loadedData.simulation_configs || []) {
    if (simConfig.receiver_positions) {
      for (const [receiverId, pos] of Object.entries(simConfig.receiver_positions)) {
        simReceiverPositions[receiverId] = pos;
      }
    }
  }

  // Restore receivers — prefer positions from simulation data over the receivers array
  const restoredReceivers: ReceiverData[] = (loadedData.receivers || []).map((saved) => ({
    id: saved.id,
    name: saved.name,
    position: (simReceiverPositions[saved.id] ?? saved.position) as [number, number, number],
    yaw: (saved as any).yaw ?? 0,
    pitch: (saved as any).pitch ?? 0,
    roll: (saved as any).roll ?? 0,
    orientationSaved: (saved as any).orientation_saved ?? false,
    focalLength: saved.focal_length ?? undefined,
    hiddenForSimulation: saved.hidden_for_simulation ?? false,
  }));

  const selectedReceiverId = loadedData.selected_receiver_id ?? null;

  // Restore grid listeners (snake_case from save → camelCase runtime type)
  const restoredGridListeners: GridListenerData[] = (loadedData.grid_listeners || []).map(
    (g) => ({
      id: g.id,
      name: g.name,
      xSpacing: g.xSpacing,
      ySpacing: g.ySpacing,
      zOffset: g.zOffset,
      showListeners: g.showListeners ?? true,
      hiddenForSimulation: g.hiddenForSimulation ?? false,
      selectedObjectIds: [...g.selectedObjectIds],
      boundingBox: g.boundingBox
        ? {
            min: g.boundingBox.min as [number, number, number],
            max: g.boundingBox.max as [number, number, number],
          }
        : null,
      points: g.points.map((p) => p as [number, number, number]),
      placementMode: g.placementMode ?? 'objects',
      drawnArea: g.drawnArea ?? null,
      pointOrientations: g.pointOrientations ?? undefined,
    }),
  );

  // Normalize IR base URL
  const irBase = irBaseUrl?.replace(/\/$/, '') || '';

  // Restore simulation configs
  const restoredSimConfigs: SimulationConfig[] = (loadedData.simulation_configs || []).map((saved) => {
    if (saved.type === 'resonance') {
      const legacyMaterials = loadedData.resonance_audio_config?.room_materials;
      const rr = saved.resonance_room;
      const restored: ResonanceSimulationConfig = {
        id: saved.id,
        display_name: saved.display_name,
        type: 'resonance',
        state: (saved.state as ResonanceSimulationConfig['state']) || 'idle',
        createdAt: Date.now(),
        simulationInstanceId: saved.simulation_instance_id,
        room: {
          bounds: rr?.bounds
            ? {
                min: [rr.bounds.min[0], rr.bounds.min[1], rr.bounds.min[2]],
                max: [rr.bounds.max[0], rr.bounds.max[1], rr.bounds.max[2]],
              }
            : null,
          materials: rr?.materials
            ? { ...rr.materials }
            : legacyMaterials
              ? { ...legacyMaterials }
              : defaultResonanceMaterials(),
        },
      };
      return restored;
    }

    // Rebuild sourceReceiverIRMapping with rewritten URLs pointing to persistent ir_files folder
    let sourceReceiverIRMapping: SourceReceiverIRMapping | undefined;
    if (saved.source_receiver_ir_mapping && irBase) {
      sourceReceiverIRMapping = {};
      for (const [sourceId, receiverMap] of Object.entries(saved.source_receiver_ir_mapping)) {
        sourceReceiverIRMapping[sourceId] = {};
        for (const [receiverId, irData] of Object.entries(receiverMap)) {
          // Rewrite URL to point to persistent ir_files folder
          const rewrittenUrl = irData.filename ? `${irBase}/${irData.filename}` : irData.url;
          // Runtime IR metadata uses snake_case (raw backend JSON, no conversion
          // in apiService.uploadImpulseResponse). Provide both camelCase and
          // snake_case keys so the object works everywhere in the codebase.
          const irMetadata: any = {
            id: irData.id,
            url: rewrittenUrl,
            name: irData.name,
            format: irData.format,
            channels: irData.channels,
            // snake_case (matches raw backend response)
            original_channels: irData.original_channels,
            sample_rate: irData.sample_rate,
            duration: irData.duration,
            file_size: irData.file_size,
            normalization_convention: irData.normalization_convention,
            channel_ordering: irData.channel_ordering,
            peak_amplitude: irData.peak_amplitude,
            acoustic_parameters: irData.acoustic_parameters,
            acoustic_parameters_bands: irData.acoustic_parameters_bands,
            speech_transfer: irData.speech_transfer,
            // camelCase aliases (for any code that uses TS interface keys)
            originalChannels: irData.original_channels,
            sampleRate: irData.sample_rate,
            fileSize: irData.file_size,
            normalizationConvention: irData.normalization_convention,
            channelOrdering: irData.channel_ordering,
            peakAmplitude: irData.peak_amplitude,
            acousticParameters: irData.acoustic_parameters,
          };
          sourceReceiverIRMapping[sourceId][receiverId] = irMetadata;
        }
      }
    }

    const hasSettings = !!saved.settings;
    const settings = saved.settings!;

    const savedSimPositions = saved.simulation_positions as {
      sources?: Record<string, number[]>;
      receivers?: Record<string, number[]>;
      sound_to_pos_key?: Record<string, string>;
      source_directivities?: Record<string, SoundDirectivity>;
      grid_listeners?: Array<{
        id: string;
        name: string;
        xSpacing: number;
        ySpacing: number;
        zOffset: number;
        selectedObjectIds: string[];
        boundingBox: { min: number[]; max: number[] } | null;
        points: number[][];
      }>;
    } | undefined;

    // Build the runtime SimulationConfig
    const restoredConfig: SimulationConfig = {
      id: saved.id,
      display_name: saved.display_name,
      type: saved.type as SimulationConfig['type'],
      state: (saved.state || 'completed') as SimulationConfig['state'],
      createdAt: Date.now(),
      simulationInstanceId: saved.simulation_instance_id,
      settings: saved.type === 'pffdtd'
        ? restorePffdtdSettings(saved.settings)
        : saved.type === 'hybrid'
        ? restoreHybridSettings(saved.settings as Partial<HybridSettings> | undefined)
        : hasSettings ? {
        max_order: settings.max_order,
        ray_tracing: settings.ray_tracing,
        air_absorption: settings.air_absorption,
        n_rays: settings.n_rays,
        parallel: settings.parallel ?? PYROOMACOUSTICS_DEFAULT_PARALLEL,
        simulation_mode: settings.simulation_mode,
        enable_grid: settings.enable_grid,
        ...pickGeometricEngineSettings(settings),
      } : {
        max_order: PYROOMACOUSTICS_DEFAULT_MAX_ORDER,
        ray_tracing: false,
        air_absorption: true,
        n_rays: 10000,
        parallel: PYROOMACOUSTICS_DEFAULT_PARALLEL,
        simulation_mode: 'foa',
        enable_grid: false,
      },
      // Runtime defaults
      faceToMaterialMap: new Map(),
      isRunning: false,
      progress: 0,
      status: 'Complete!',
      error: null,
      // Restored state
      simulationResults: saved.simulation_results ?? null,
      currentSimulationId: saved.current_simulation_id,
      currentSimulationRunId: saved.current_simulation_run_id,
      runProblems: saved.run_problems,
      hybridInfo: saved.hybrid_info ?? undefined,
      importedIRIds: saved.imported_ir_ids,
      sourceReceiverIRMapping,
      // Restore simulation-time source/receiver positions (needed by the mismatch
      // "red" coloring after refresh — soundToPosKey maps restored sound IDs back
      // to their simulation source position key).
      simulationPositions: savedSimPositions
        ? {
            sources: Object.fromEntries(
              Object.entries(savedSimPositions.sources ?? {}).map(([k, v]) => [k, v as [number, number, number]])
            ),
            receivers: Object.fromEntries(
              Object.entries(savedSimPositions.receivers ?? {}).map(([k, v]) => [k, v as [number, number, number]])
            ),
            soundToPosKey: savedSimPositions.sound_to_pos_key
              ? { ...savedSimPositions.sound_to_pos_key }
              : undefined,
            sourceDirectivities: savedSimPositions.source_directivities
              ? { ...savedSimPositions.source_directivities }
              : undefined,
            gridListeners: savedSimPositions.grid_listeners
              ? savedSimPositions.grid_listeners.map((g) => ({
                  id: g.id,
                  name: g.name,
                  xSpacing: g.xSpacing,
                  ySpacing: g.ySpacing,
                  zOffset: g.zOffset,
                  selectedObjectIds: [...g.selectedObjectIds],
                  boundingBox: g.boundingBox
                    ? {
                        min: g.boundingBox.min as [number, number, number],
                        max: g.boundingBox.max as [number, number, number],
                      }
                    : null,
                  points: g.points.map((p) => p as [number, number, number]),
                }))
              : undefined,
          }
        : undefined,
      // Speckle material assignments (attached as any for pass-through)
      speckleMaterialAssignments: saved.speckle_material_assignments,
      speckleLayerName: saved.speckle_layer_name,
      speckleGeometryObjectIds: saved.speckle_geometry_object_ids,
      speckleScatteringAssignments: saved.speckle_scattering_assignments,
      speckleAcousticSelection: deserializeAcousticSelection(saved.speckle_acoustic_selection),
      savedObjectVisibility: deserializeObjectVisibility(saved.saved_object_visibility),
      simulatedRevision: saved.simulated_revision ?? undefined,
      // Import-IRs advanced settings
      irGain: saved.ir_gain ?? undefined,
      materialAssignmentsEnabled: saved.material_assignments_enabled ?? undefined,
      irImportMode: saved.ir_import_mode ?? undefined,
    } as any;

    if (!hasSettings && saved.type !== 'pffdtd' && saved.type !== 'hybrid') {
      delete (restoredConfig as any).settings;
      delete (restoredConfig as any).faceToMaterialMap;
    }

    return restoredConfig;
  });

  const activeSimulationIndex = loadedData.active_simulation_index ?? null;

  // Custom-material snapshot first: simulation-card signatures include the
  // coefficients of their assigned custom materials.
  useCustomMaterialStore.getState().setSnapshot(loadedData.custom_materials ?? []);
  useDirectivityStore.getState().setSnapshot(loadedData.directivities ?? []);

  // Baseline the "Regenerate" snapshots: a restored card starts clean (the
  // snapshot is transient and never saved). In place — later restore passes
  // keep references to these config objects.
  soundConfigs.forEach((c) => Object.assign(c, captureGenerationSignature(c)));
  restoredSimConfigs.forEach((c) => Object.assign(c, captureGenerationSignature(c)));

  const resonanceAudioConfig: ResonanceAudioConfig | null = loadedData.resonance_audio_config ? {
    enabled: loadedData.resonance_audio_config.enabled,
    ambisonicOrder: loadedData.resonance_audio_config.ambisonic_order,
    roomDimensions: loadedData.resonance_audio_config.room_dimensions,
    roomMaterials: loadedData.resonance_audio_config.room_materials,
  } : null;

  return {
    soundConfigs,
    soundEvents,
    soundVolumes,
    soundTimestamps,
    iterationLinks: loadedData.iteration_links ?? {},
    iterationTrims: loadedData.iteration_trims ?? {},
    iterationVariations: loadedData.iteration_variations ?? {},
    soundVariationModes: loadedData.sound_variation_modes ?? {},
    globalSettings,
    receivers: restoredReceivers,
    gridListeners: restoredGridListeners,
    selectedReceiverId,
    simulationConfigs: restoredSimConfigs,
    activeSimulationIndex,
    resonanceAudioConfig,
    acousticRegion: deserializeAcousticSelection(loadedData.acoustic_region) ?? null,
    mutedSounds: loadedData.muted_sounds ?? [],
    // Legacy saves stored one soloed id; restoreMuteSolo expands ids to whole tracks.
    soloedSounds: loadedData.soloed_sounds ?? (loadedData.soloed_sound ? [loadedData.soloed_sound] : []),
    mutedSceneGroups: loadedData.muted_scene_groups ?? [],
    soloedSceneGroups: loadedData.soloed_scene_groups ?? [],
    sceneGroupVolumesDb: loadedData.scene_group_volumes_db ?? {},
    excludedIterations: loadedData.excluded_iterations ?? {},
    exclusionReasons: loadedData.exclusion_reasons ?? {},
  };
}

// ============================================================================
// Analysis State Serialization (Hierarchical)
// ============================================================================

function stripEntityRaw(entity: any): any {
  if (!entity) return entity;
  const { raw, ...rest } = entity;
  return rest;
}

export function buildAnalysisStateSave(
  analysisConfigs: AnalysisConfig[],
  analysisResults: AnalysisResult[],
  activeTab: number,
  soundConfigs?: Array<{ parentUsageOriginalIndex?: number }>,
  cardFlowState?: { contextAdvanced: number[]; usageAdvanced: number[]; contextToUsage: Record<number, number[]>; usageToSound: Record<number, number[]> },
): { analysis_state: AnalysisState; analysis_ids: string[]; scenario_ids: string[] } {
  const resultsByIndex = new Map<number, AnalysisResult>();
  for (const r of analysisResults) {
    resultsByIndex.set(r.configIndex, r);
  }

  const configs: SerializedAnalysisConfig[] = analysisConfigs.map((config, configIndex) => {
    const base: SerializedAnalysisConfig = {
      type: config.type,
      display_name: (config as any).display_name,
      parentContextOriginalIndex: (config as any).parentContextOriginalIndex,
    };
    if (config.scene_id) base.scene_id = config.scene_id;
    if (config.savedObjectVisibility) base.saved_object_visibility = serializeObjectVisibility(config.savedObjectVisibility);
    if (config.footnote) base.footnote = config.footnote;
    if (config.sceneGroups?.length) base.sceneGroups = config.sceneGroups;

    if ('numSounds' in config) base.numSounds = (config as any).numSounds;
    if ('textInput' in config) base.textInput = (config as any).textInput;
    if ('userContext' in config) base.userContext = (config as any).userContext;
    if ('useAnalysisResult' in config) base.useAnalysisResult = (config as any).useAnalysisResult;
    if (config.type === 'text' && (config as any).drawnArea) {
      base.drawnArea = (config as any).drawnArea;
    }
    if ('peopleCount' in config) base.peopleCount = (config as any).peopleCount;
    if ('likeliness' in config) base.likeliness = (config as any).likeliness;
    if (config.type === 'scenario' && config.soundDetail) base.soundDetail = config.soundDetail;
    if (config.type === 'scenario' && config.liveliness) base.liveliness = config.liveliness;
    if (config.type === 'scenario' && config.referenceImageFilename) {
      base.referenceImageFilename = config.referenceImageFilename;
      base.referenceImageName = config.referenceImageName;
    }
    if ('timelineDurationMs' in config) base.timelineDurationMs = (config as any).timelineDurationMs;
    if ('analysisOptions' in config) base.analysisOptions = (config as any).analysisOptions;
    if ('applyNoiseReduction' in config) base.applyNoiseReduction = (config as any).applyNoiseReduction;
    if (config.type === 'audio' && (config as any).persistedAudioFilename) {
      base.audio_filename = (config as any).persistedAudioFilename;
    }

    const result = resultsByIndex.get(configIndex);
    if (result && result.prompts.length > 0) {
      base.prompts = result.prompts.map((p) => ({
        id: p.id,
        text: p.text,
        displayName: p.displayName,
        selected: p.selected,
        entities: p.entities?.map(stripEntityRaw),
        position: p.position,
        metadata: p.metadata as Record<string, unknown> | undefined,
      }));
    }

    if (config.type === 'model-analysis') {
      const mc = config as any;
if (mc.analysisResult?.architecturalObjects) {
          base.analysisResult = {
            analysisId: mc.analysisResult.analysisId,
            architecturalObjects: mc.analysisResult.architecturalObjects,
          };
          if (mc.analysisResult.spaceTitle) {
            base.analysisResult.spaceTitle = mc.analysisResult.spaceTitle;
          }
          if (mc.analysisResult.spaceDescription) {
            base.analysisResult.spaceDescription = mc.analysisResult.spaceDescription;
          }
          if (mc.analysisResult.zones?.length) {
            base.analysisResult.zones = mc.analysisResult.zones;
          }
        }
    }

    if (config.type === 'scenario') {
      const sc = config as any;
      if (sc.scenarioResult) base.scenarioResult = sc.scenarioResult;
      if (sc.scenarioId) base.scenarioId = sc.scenarioId;
      if (sc.foleyResult) base.foleyResult = sc.foleyResult;
      if (sc.selectedFoleyKeys?.length) base.selectedFoleyKeys = [...sc.selectedFoleyKeys];
      // Scene edit chat thread (a turn still running is saved as its last state).
      if (sc.editChat?.length) base.editChat = sc.editChat.slice(-SCENE_EDIT.HISTORY_SAVE_MAX);
    }
    // Composer "Where" (picked objects, area outline) and the photo's point of view: only when set.
    if (config.type === 'scenario' && config.sceneScope) base.sceneScope = config.sceneScope;
    if (config.type === 'scenario' && config.viewpointListenerId) base.viewpointListenerId = config.viewpointListenerId;
    // A scene split into zones: its slots, the zones decision (never asked twice) and the Shared beds.
    if (config.type === 'scenario' && config.zoneRuns?.length) base.zoneRuns = config.zoneRuns;
    if (config.type === 'scenario' && config.zonesDecision) base.zonesDecision = config.zonesDecision;
    if (config.type === 'scenario' && config.sharedBeds) base.sharedBeds = config.sharedBeds;

    // Hierarchical: link child sound configs by matching parentUsageOriginalIndex
    if (soundConfigs && (config.type === 'model-analysis' || config.type === 'text' || config.type === 'audio' || config.type === 'scenario' || config.type === 'freeform')) {
      const childIndices: number[] = [];
      soundConfigs.forEach((sc, si) => {
        if (sc.parentUsageOriginalIndex === configIndex) {
          childIndices.push(si);
        }
      });
      if (childIndices.length > 0) {
        base.sound_config_indices = childIndices;
      }
    }

    return base;
  });

  const analysis_ids: string[] = [];
  const scenario_ids: string[] = [];
  for (const config of analysisConfigs) {
    if (config.type === 'model-analysis') {
      const mc = config as any;
      if (mc.analysisResult?.analysisId) analysis_ids.push(mc.analysisResult.analysisId);
    }
    if (config.type === 'scenario') {
      const sc = config as any;
      // The scenario files the agents read back (foley, speech, orchestration), the card's own and every zone's,
      // or the 24 h janitor deletes them. Foley and speech results live on the card itself: no file to keep.
      for (const id of [sc.scenarioId, ...sceneScenarioIds(config)]) {
        if (id && !scenario_ids.includes(id)) scenario_ids.push(id);
      }
    }
  }

  const analysisState: AnalysisState = {
    active_tab: activeTab,
    configs,
  };

  if (cardFlowState) {
    analysisState.card_flow = {
      contextAdvanced: cardFlowState.contextAdvanced,
      usageAdvanced: cardFlowState.usageAdvanced,
      contextToUsageMap: cardFlowState.contextToUsage,
      usageToSoundMap: cardFlowState.usageToSound,
    };
  }

  // ── Rebuild card-flow Maps from config data ──────────────────────────────
  // The cardFlowStore Maps may be empty if recordContextAdvanceWithChild /
  // recordUsageAdvanceWithChild were never called.  Rebuild them from the
  // parent-child indices embedded in the config data so the hierarchy always
  // survives a round-trip.
  const rebuiltContextToUsage: Record<number, number[]> = {};
  const rebuiltUsageToSound: Record<number, number[]> = {};
  const rebuiltContextAdvanced = new Set<number>(cardFlowState?.contextAdvanced ?? []);
  const rebuiltUsageAdvanced = new Set<number>(cardFlowState?.usageAdvanced ?? []);

  for (const config of analysisConfigs) {
    const pci = (config as any).parentContextOriginalIndex as number | undefined;
    const configIndex = analysisConfigs.indexOf(config);
    if (pci !== undefined && pci >= 0) {
      if (!rebuiltContextToUsage[pci]) rebuiltContextToUsage[pci] = [];
      if (!rebuiltContextToUsage[pci].includes(configIndex)) {
        rebuiltContextToUsage[pci].push(configIndex);
      }
      rebuiltContextAdvanced.add(pci);
      rebuiltUsageAdvanced.add(configIndex);
    }
  }

  for (const sc of (soundConfigs ?? [])) {
    const pui = (sc as any).parentUsageOriginalIndex as number | undefined;
    if (pui !== undefined && pui >= 0) {
      if (!rebuiltUsageToSound[pui]) rebuiltUsageToSound[pui] = [];
      const si = (soundConfigs ?? []).indexOf(sc as any);
      if (!rebuiltUsageToSound[pui].includes(si)) {
        rebuiltUsageToSound[pui].push(si);
      }
      rebuiltUsageAdvanced.add(pui);
    }
  }

  // Merge with store-provided data (store wins on keys, but rebuilt fills gaps)
  const mergedContextToUsage: Record<number, number[]> = { ...rebuiltContextToUsage };
  if (cardFlowState?.contextToUsage) {
    for (const [k, v] of Object.entries(cardFlowState.contextToUsage)) {
      const nk = Number(k);
      mergedContextToUsage[nk] = v;
    }
  }
  const mergedUsageToSound: Record<number, number[]> = { ...rebuiltUsageToSound };
  if (cardFlowState?.usageToSound) {
    for (const [k, v] of Object.entries(cardFlowState.usageToSound)) {
      const nk = Number(k);
      mergedUsageToSound[nk] = v;
    }
  }

  const mergedContextAdvanced = [...rebuiltContextAdvanced];
  const mergedUsageAdvanced = [...rebuiltUsageAdvanced];

  analysisState.card_flow = {
    contextAdvanced: mergedContextAdvanced,
    usageAdvanced: mergedUsageAdvanced,
    contextToUsageMap: mergedContextToUsage,
    usageToSoundMap: mergedUsageToSound,
  };

  return {
    analysis_state: analysisState,
    analysis_ids,
    scenario_ids,
  };
}

/** A saved prompt's metadata; saves before dB(A) levels held a dBFS `dbfs` level (+98). */
function restorePromptMetadata(metadata: Record<string, unknown> | undefined): TextPromptResult['metadata'] {
  if (!metadata) return undefined;
  const { dbfs, ...rest } = metadata;
  // Saved JSON of our own TextPromptResult metadata (system boundary: the scene file).
  const restored = rest as NonNullable<TextPromptResult['metadata']>;
  if (restored.level_dba === undefined && typeof dbfs === 'number') restored.level_dba = legacyDbfsToDbA(dbfs);
  return restored;
}

export function restoreAnalysisState(analysisState: AnalysisState): {
  analysisConfigs: AnalysisConfig[];
  analysisResults: AnalysisResult[];
  activeTab: number;
  soundConfigParentIndices: Map<number, number>;
  cardFlowState: {
    contextAdvanced: number[];
    usageAdvanced: number[];
    contextToUsage: Record<number, number[]>;
    usageToSound: Record<number, number[]>;
  } | null;
} {
  const analysisResults: AnalysisResult[] = [];

  const analysisConfigs: AnalysisConfig[] = analysisState.configs.map((saved, configIndex) => {
    const config: any = {
      type: saved.type,
      display_name: saved.display_name,
      parentContextOriginalIndex: saved.parentContextOriginalIndex,
    };
    if (saved.scene_id) config.scene_id = saved.scene_id;
    if (saved.saved_object_visibility) config.savedObjectVisibility = deserializeObjectVisibility(saved.saved_object_visibility);
    if (saved.footnote) config.footnote = saved.footnote;
    if (saved.share_hidden) config.share_hidden = true;
    if (saved.sceneGroups?.length) config.sceneGroups = saved.sceneGroups;

    if (saved.numSounds !== undefined) config.numSounds = saved.numSounds;
    if (saved.textInput !== undefined) config.textInput = saved.textInput;
    if (saved.userContext !== undefined) config.userContext = saved.userContext;
    if (saved.useAnalysisResult !== undefined) config.useAnalysisResult = saved.useAnalysisResult;
    if (saved.peopleCount !== undefined) config.peopleCount = saved.peopleCount;
    if (saved.likeliness !== undefined) config.likeliness = saved.likeliness;
    if (saved.soundDetail !== undefined) config.soundDetail = saved.soundDetail;
    if (saved.liveliness !== undefined) config.liveliness = saved.liveliness;
    // URL resolved after load (analysisStore.rehydrateSceneImages), against the audio base URL.
    if (saved.referenceImageFilename) {
      config.referenceImageFilename = saved.referenceImageFilename;
      config.referenceImageName = saved.referenceImageName;
    }
    if (saved.timelineDurationMs !== undefined) config.timelineDurationMs = saved.timelineDurationMs;
    if (saved.analysisOptions) config.analysisOptions = saved.analysisOptions;
    if (saved.applyNoiseReduction !== undefined) config.applyNoiseReduction = saved.applyNoiseReduction;

    if (saved.type === 'model-analysis') {
      config.liveScreenshots = [];
      config.modelEntities = [];
      if (saved.analysisResult) config.analysisResult = saved.analysisResult;
    }
    if (saved.type === 'audio') {
      config.audioFile = null;
      config.audioInfo = null;
      config.audioBuffer = null;
      config.persistedAudioFilename = saved.audio_filename || undefined;
    }
    if (saved.type === 'text') {
      config.isGenerating = false;
      config.generationError = null;
      config.drawnArea = saved.drawnArea ?? null;
    }
    if (saved.type === 'freeform') {
      config.isEditing = false;
    }
    if (saved.type === 'scenario') {
      config.scenarioRawText = '';
      config.scenarioResult = saved.scenarioResult || null;
      config.scenarioId = saved.scenarioId ?? null;
      config.foleyResult = saved.foleyResult || null;
      config.selectedFoleyKeys = saved.selectedFoleyKeys || [];
      config.timelineDurationMs = saved.timelineDurationMs ?? AUDIO_PLAYBACK.TIMELINE_FIXED_DURATION_MS;
      if (saved.editChat?.length) config.editChat = saved.editChat;
      if (saved.sceneScope) config.sceneScope = saved.sceneScope;
      if (saved.viewpointListenerId) config.viewpointListenerId = saved.viewpointListenerId;
      if (saved.zoneRuns?.length) config.zoneRuns = saved.zoneRuns;
      if (saved.zonesDecision) config.zonesDecision = saved.zonesDecision;
      // A save without `done` predates it: not done, so a resume asks the shared-beds agent again.
      if (saved.sharedBeds) config.sharedBeds = { beds: saved.sharedBeds.beds, done: saved.sharedBeds.done === true };
    }

    if (saved.prompts && saved.prompts.length > 0) {
      analysisResults.push({
        configIndex,
        prompts: saved.prompts.map((p) => ({
          id: p.id,
          text: p.text,
          displayName: p.displayName,
          selected: p.selected,
          entities: p.entities,
          position: p.position,
          metadata: restorePromptMetadata(p.metadata),
        })) as TextPromptResult[],
      });
    }

    return config as AnalysisConfig;
  });

  // Restored cards start clean — see the sound/simulation restore above.
  analysisConfigs.forEach((c) => Object.assign(c, captureGenerationSignature(c)));

  const parentIndices = buildParentIndexMap(analysisState.configs);

  return {
    analysisConfigs,
    analysisResults,
    activeTab: analysisState.active_tab,
    soundConfigParentIndices: parentIndices,
    cardFlowState: analysisState.card_flow
      ? {
          contextAdvanced: analysisState.card_flow.contextAdvanced,
          usageAdvanced: analysisState.card_flow.usageAdvanced,
          contextToUsage: analysisState.card_flow.contextToUsageMap,
          usageToSound: analysisState.card_flow.usageToSoundMap,
        }
      : null,
  };
}

function buildParentIndexMap(configs: SerializedAnalysisConfig[]): Map<number, number> {
  const map = new Map<number, number>();
  configs.forEach((saved, configIndex) => {
    if (saved.sound_config_indices) {
      for (const si of saved.sound_config_indices) {
        map.set(si, configIndex);
      }
    }
  });
  return map;
}
