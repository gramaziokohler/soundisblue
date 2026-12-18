/**
 * A saved scene into the stores, and the stores emptied. Synchronous, so that nothing renders or saves a
 * half-restored scene.
 */

import {
  clearUndoHistory,
  restoreAcousticSelection,
  useAcousticLayerStore,
  useAcousticsSimulationStore,
  useAnalysisStore,
  useAreaDrawingStore,
  useAudioControlsStore,
  useCardFlowStore,
  useGridListenersStore,
  usePyroomAcousticsStore,
  useReceiversStore,
  useShareConfigStore,
  useSoundscapeStore,
  useUIStore,
} from '@/store';
import { reapplyUserPreferences } from '@/lib/user-preferences-sync';
import { LISTENING_GAIN } from '@/utils/constants';
import type { SoundscapeData } from '@/types/soundscape';
import { restoreAnalysisState, restoreSoundscapeState } from '@/utils/soundscape-serializer';

/** A ref of the page that is set for the next effect run. */
export interface MutableFlag {
  current: boolean;
}

/**
 * A project / model was (re)loaded or reset: nothing before this point may be
 * undone (Ctrl+Z must never "undo the load"). Cleared again one macrotask later
 * so the load's follow-up effects (material / entity syncs) don't become steps.
 */
export function resetUndoAfterLoad(): void {
  clearUndoHistory();
  setTimeout(clearUndoHistory, 0);
}

/** Empty every domain store, so that a project never starts with cards of what was open before. */
export function clearScene(): void {
  useSoundscapeStore.getState().restoreSoundscape([], [], {});
  useReceiversStore.getState().clearReceivers();
  useGridListenersStore.getState().restoreGridListeners([]);
  useAcousticsSimulationStore.getState().restoreSimulationState([], null);
  useAnalysisStore.getState().restoreAnalysisState({
    analysisConfigs: [],
    analysisResults: [],
    activeTab: 0,
  });
  const audio = useAudioControlsStore.getState();
  audio.stopAll();
  audio.restoreVolumes({});
  // A new scene starts with the listening gain calibrated levels need; a loaded one sets its own.
  audio.setListeningGainDb(LISTENING_GAIN.NEW_SCENE_DB);
  audio.restoreSoundTimestamps({});
  audio.restoreIterationLinks({});
  audio.restoreIterationTrims({});
  audio.restoreVariations({}, {});
  audio.restoreExclusions({}, {});
  audio.restoreMuteSolo([], []);
  audio.restoreSceneGroupMix([], [], {});
  useAcousticLayerStore.getState().clearAcousticLayer();
  useShareConfigStore.getState().restore(null);
  resetUndoAfterLoad();
}

/**
 * Put a saved scene into the stores, which must be empty (`clearScene`).
 *
 * @param suppressOrchestrateBakeRef - Armed when sounds come back: their schedule is exact, so the page must
 *   not bake it again
 */
export function restoreScene(
  data: SoundscapeData,
  audioBaseUrl: string,
  irBaseUrl: string | undefined,
  suppressOrchestrateBakeRef: MutableFlag,
): void {
  const restored = restoreSoundscapeState(data, audioBaseUrl, irBaseUrl);
  useShareConfigStore.getState().restore(data.share_config);
  const soundGen = useSoundscapeStore.getState();
  if (restored.soundEvents.length > 0) {
    suppressOrchestrateBakeRef.current = true;
  }
  soundGen.restoreSoundscape(restored.soundConfigs, restored.soundEvents, {
    duration: restored.globalSettings.duration,
    steps: restored.globalSettings.steps,
    negativePrompt: restored.globalSettings.negativePrompt,
    audioModel: restored.globalSettings.audioModel,
    ttsModel: restored.globalSettings.ttsModel,
    orchestrateSoundsEnabled: restored.globalSettings.orchestrateSoundsEnabled,
  });
  void soundGen.rehydrateSampleAudioConfigs();
  useAudioControlsStore.getState().restoreVolumes(restored.soundVolumes);
  useAudioControlsStore.getState().setListeningGainDb(restored.globalSettings.listeningGainDb);
  useAudioControlsStore.getState().restoreSoundTimestamps(restored.soundTimestamps);

  let maxEndSec = 0;
  for (const timestamps of Object.values(restored.soundTimestamps)) {
    for (const ts of timestamps) maxEndSec = Math.max(maxEndSec, ts + 10);
  }
  if (maxEndSec > 0) {
    const audioDurMs = Math.ceil((maxEndSec + 10) / 30) * 30 * 1000;
    const currentDurMs = useAudioControlsStore.getState().timelineDurationMs;
    if (audioDurMs > currentDurMs) {
      useAudioControlsStore.getState().setTimelineDurationMs(audioDurMs);
    }
  }

  useAudioControlsStore.getState().restoreIterationLinks(restored.iterationLinks);
  useAudioControlsStore.getState().restoreIterationTrims(restored.iterationTrims);
  useAudioControlsStore.getState().restoreVariations(restored.iterationVariations, restored.soundVariationModes);
  useAudioControlsStore.getState().restoreMuteSolo(restored.mutedSounds, restored.soloedSounds);
  useAudioControlsStore.getState().restoreSceneGroupMix(
    restored.mutedSceneGroups, restored.soloedSceneGroups, restored.sceneGroupVolumesDb,
  );
  useAudioControlsStore.getState().restoreExclusions(restored.excludedIterations, restored.exclusionReasons);

  if (restored.receivers.length > 0) {
    useReceiversStore.getState().restoreReceivers(restored.receivers, restored.selectedReceiverId);
  }
  if (restored.gridListeners.length > 0) {
    useGridListenersStore.getState().restoreGridListeners(restored.gridListeners);
  }
  if (restored.simulationConfigs.length > 0) {
    restored.simulationConfigs.forEach(config => {
      if (config.type === 'pyroomacoustics' && config.simulationInstanceId) {
        usePyroomAcousticsStore.getState().seedInstance(config.simulationInstanceId, {});
      }
    });
    useAcousticsSimulationStore.getState().restoreSimulationState(
      restored.simulationConfigs,
      restored.activeSimulationIndex,
    );
  }
  if (data.analysis_state) {
    const analysisRestored = restoreAnalysisState(data.analysis_state);
    useAnalysisStore.getState().restoreAnalysisState({
      analysisConfigs: analysisRestored.analysisConfigs,
      analysisResults: analysisRestored.analysisResults,
      activeTab: analysisRestored.activeTab,
    });
    useAreaDrawingStore.getState().hydrateFromConfigs(analysisRestored.analysisConfigs);
    useAnalysisStore.getState().rehydrateAudioContextSources(audioBaseUrl);
    useAnalysisStore.getState().rehydrateSceneImages(audioBaseUrl);
    if (analysisRestored.soundConfigParentIndices.size > 0) {
      const storeState = useSoundscapeStore.getState();
      const configs = storeState.soundConfigs.map((c, i) => {
        const parent = analysisRestored.soundConfigParentIndices.get(i);
        return parent !== undefined ? { ...c, parentUsageOriginalIndex: parent } : c;
      });
      useSoundscapeStore.setState({ soundConfigs: configs });
    }
    if (analysisRestored.cardFlowState) {
      const cf = analysisRestored.cardFlowState;
      useCardFlowStore.setState({
        contextAdvanced: new Set(cf.contextAdvanced),
        usageAdvanced: new Set(cf.usageAdvanced),
        contextToUsageMap: new Map(Object.entries(cf.contextToUsage).map(([k, v]) => [Number(k), v])),
        usageToSoundMap: new Map(Object.entries(cf.usageToSound).map(([k, v]) => [Number(k), v])),
      });
      if (cf.usageAdvanced.length > 0) {
        useUIStore.getState().setActiveSoundParentIndex(cf.usageAdvanced[0]);
      }
    }
  }
  // The domain was reset before this load — re-apply the model's saved region.
  restoreAcousticSelection(restored.acousticRegion);
  // User preferences win over the project's saved generation settings so the
  // person's Advanced Settings follow them across models.
  reapplyUserPreferences();
  resetUndoAfterLoad();
}
