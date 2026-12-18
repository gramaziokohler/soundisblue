/** What is saved of the open project: the stores' content as one payload, and its fingerprint. */

import {
  getAcousticSelectionForSave,
  pruneShareConfig,
  selectShareConfig,
  useAcousticsSimulationStore,
  useAnalysisStore,
  useAudioControlsStore,
  useCardFlowStore,
  useGridListenersStore,
  useModelStore,
  useReceiversStore,
  useShareConfigStore,
  useSoundscapeStore,
} from '@/store';
import type { ScenePayload } from '@/types/soundscape';
import { buildAnalysisStateSave, buildSoundscapeSavePayload } from '@/utils/soundscape-serializer';

/**
 * Model revision the scene belongs to: the one on screen. Before it has loaded, the one the scene was
 * saved on, so that the first moments after a load do not look like a change. While an older version is
 * looked at, the latest one: the scene's links are those of the latest version, and looking changes nothing.
 */
function sceneModelRevision(): number | undefined {
  const { manifest, comparisonBase, viewedRevision, headRevision } = useModelStore.getState();
  if (viewedRevision !== null && headRevision !== null) return headRevision;
  return manifest?.revision ?? comparisonBase?.revision;
}

/**
 * The full save payload. Reads LIVE store state, never render snapshots: saves run right after
 * imperative store writes, before React has re-rendered.
 *
 * @param uploadedFilenames - Server file name of each sound that exists only in the browser, by event id
 */
export function buildScenePayload(uploadedFilenames: Record<string, string> = {}): ScenePayload {
  const cardFlow = useCardFlowStore.getState();
  const analysis = useAnalysisStore.getState();
  const sound = useSoundscapeStore.getState();
  const receivers = useReceiversStore.getState();
  const simulations = useAcousticsSimulationStore.getState();
  const audio = useAudioControlsStore.getState();
  const { gridListeners } = useGridListenersStore.getState();
  const project = useModelStore.getState().project;

  const analysisState = buildAnalysisStateSave(
    analysis.analysisConfigs,
    analysis.analysisResults,
    analysis.activeAnalysisTab,
    sound.soundConfigs.map((c) => ({ parentUsageOriginalIndex: c.parentUsageOriginalIndex })),
    {
      contextAdvanced: [...cardFlow.contextAdvanced],
      usageAdvanced: [...cardFlow.usageAdvanced],
      contextToUsage: Object.fromEntries(cardFlow.contextToUsageMap),
      usageToSound: Object.fromEntries(cardFlow.usageToSoundMap),
    },
  );

  const payload = buildSoundscapeSavePayload(
    project?.project_id ?? '',
    project?.name ?? '',
    sound.soundConfigs,
    sound.soundscapeData ?? [],
    {
      duration: sound.globalDuration,
      steps: sound.globalSteps,
      negativePrompt: sound.globalNegativePrompt,
      audioModel: sound.audioModel,
      ttsModel: sound.ttsModel,
      orchestrateSoundsEnabled: sound.orchestrateSoundsEnabled,
      listeningGainDb: audio.listeningGainDb,
    },
    audio.soundVolumes,
    uploadedFilenames,
    receivers.receivers,
    gridListeners,
    receivers.selectedReceiverId,
    simulations.simulationConfigs,
    simulations.activeSimulationIndex,
    undefined,
    audio.soundTimestamps,
    audio.iterationLinks,
    [...audio.mutedSounds],
    [...audio.soloedSounds],
    audio.excludedIterations,
    audio.exclusionReasons,
    audio.iterationTrims,
    getAcousticSelectionForSave(),
    {
      mutedSceneGroups: [...audio.mutedGroups],
      soloedSceneGroups: [...audio.soloedGroups],
      sceneGroupVolumesDb: audio.groupVolumesDb,
    },
  );
  const scene = payload.soundscape_data;
  scene.model_revision = sceneModelRevision();
  scene.analysis_state = analysisState.analysis_state;

  // Per-occurrence variation (clip-variation.ts): only hand-set values are stored.
  const { iterationVariations, soundVariationModes } = audio;
  if (Object.keys(iterationVariations).length > 0) scene.iteration_variations = iterationVariations;
  if (Object.keys(soundVariationModes).length > 0) scene.sound_variation_modes = soundVariationModes;

  // Public share selection, pruned of deleted scenes / simulations / listeners.
  const shareConfig = pruneShareConfig(selectShareConfig(useShareConfigStore.getState()), {
    scene: new Set(analysis.analysisConfigs.map((c) => c.scene_id).filter((id): id is string => !!id)),
    simulation: new Set(simulations.simulationConfigs.map((c) => c.id)),
    listener: new Set([...receivers.receivers.map((r) => r.id), ...gridListeners.map((g) => g.id)]),
  });
  const hasShareSelection =
    shareConfig.sceneIds.length + shareConfig.simulationIds.length + shareConfig.listenerIds.length > 0 ||
    shareConfig.links.length > 0 ||
    !!shareConfig.linksInEditor;
  if (hasShareSelection) scene.share_config = shareConfig;

  // Analyses whose files the backend copies into the project.
  if (analysisState.analysis_ids.length > 0) payload.analysis_ids = analysisState.analysis_ids;
  if (analysisState.scenario_ids.length > 0) payload.scenario_ids = analysisState.scenario_ids;
  return payload;
}

/** JSON with the keys of every object sorted: key order and object identity do not count as a change. */
function stableStringify(value: unknown): string {
  return JSON.stringify(value, (_key, val: unknown) =>
    val && typeof val === 'object' && !Array.isArray(val)
      ? Object.fromEntries(Object.entries(val).sort(([a], [b]) => (a < b ? -1 : 1)))
      : val,
  );
}

/**
 * Fingerprint of everything that is saved. Left out: the time stamp the serializer puts on every build,
 * the project's id and name, which the server sets, and the URL lists, which follow from the rest. Blob
 * URLs of uploaded sounds are stable within a session, so they cause no repeated saves.
 */
export function sceneFingerprint(): string {
  const { soundscape_data, analysis_ids, scenario_ids } = buildScenePayload();
  const { created_at: _createdAt, project_id: _id, model_name: _name, ...scene } = soundscape_data;
  return stableStringify({ scene, analysis_ids, scenario_ids });
}
