'use client';

/** Hook that builds the DAW timeline sounds from the soundscape and handles timeline show, refresh and WAV export. */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { useAcousticsSimulationStore, useAudioControlsStore, useSoundscapeStore, useTransportTimeStore, useUIStore } from '@/store';
import {
  extractTimelineSoundsFromData,
} from '@/lib/audio/utils/timeline-utils';
import {
  exportSoundscapeToWav,
  type SoundscapeExportConfig,
  type ExportFormat,
} from '@/lib/audio/SoundscapeExporter';
import { UI_TIMING } from '@/utils/constants';
import { legacyDbfsToDbA, levelResolver, playbackGain } from '@/lib/audio/utils/calibrated-level';
import { groupVolumeOffsetDb } from '@/lib/audio/utils/scene-groups';
import { useMuteSoloGroups } from '@/hooks/useMuteSoloGroups';
import { useOnFloatingPanelsCollapse } from '@/hooks/useOnFloatingPanelsCollapse';
import type { SoundEvent } from '@/types';
import type { AudioOrchestrator } from '@/lib/audio/AudioOrchestrator';
import type { TimelineSound } from '@/types/audio';

interface TimelineProps {
  isViewerReady: boolean;
  soundscapeData: SoundEvent[] | null;
  selectedVariants: any;
  soundTrims: any;
  timelineDurationMs: number;
  audioOrchestrator: AudioOrchestrator | null;
  soundVolumes: Record<string, number>;
  mutedSounds: Set<string>;
  soloedSounds: Set<string>;
  listenerOrientation: { x: number; y: number; z: number };
  isFirstPersonMode: boolean;
}

interface TimelineResult {
  timelineSounds: TimelineSound[];
  soundMetadataReady: boolean;
  showTimeline: boolean;
  setShowTimeline: (v: boolean) => void;
  handleRefreshTimeline: () => void;
  handleDownloadTimeline: (format: ExportFormat) => Promise<void>;
  isBakingSchedule: boolean;
  handleCloseTimeline: () => void;
  handleToggleTimeline: () => void;
}

export function useSpeckleTimeline({
  isViewerReady,
  soundscapeData,
  selectedVariants,
  soundTrims,
  timelineDurationMs,
  audioOrchestrator,
  soundVolumes,
  mutedSounds,
  soloedSounds,
  listenerOrientation,
  isFirstPersonMode,
}: TimelineProps): TimelineResult {
  const [timelineSounds, setTimelineSounds] = useState<TimelineSound[]>([]);
  const [soundMetadataReady, setSoundMetadataReady] = useState(false);
  const showTimeline = useUIStore((s) => s.showTimeline);
  // Calibration anchor — playback/export gain is target − globalBaseDbfs.
  const globalBaseDbfs = useAudioControlsStore((s) => s.globalBaseDbfs);
  const setShowTimeline = useUIStore((s) => s.setShowTimeline);
  // Always start "closed" so opening a model / refreshing a page never
  // auto-expands the DAW timeline — not even when a restored soundscape
  // populates timelineSounds. The user must explicitly expand it.
  const userClosedTimelineRef = useRef(true);

  // Keep the ref pinned to "closed" through the initial restore so a persisted
  // `showTimeline: true` from a previous session cannot re-open the dock.
  useEffect(() => {
    userClosedTimelineRef.current = true;
  }, []);
  // Opening another model re-arms the latch: a timeline the user opened on the
  // previous stage must not auto-reopen when the new model's sounds arrive.
  useOnFloatingPanelsCollapse(() => {
    userClosedTimelineRef.current = true;
  });

  const handleCloseTimeline = useCallback(() => {
    userClosedTimelineRef.current = true;
    setShowTimeline(false);
  }, [setShowTimeline]);

  const handleToggleTimeline = useCallback(() => {
    if (showTimeline) {
      setShowTimeline(false);
    } else {
      userClosedTimelineRef.current = false;
      setShowTimeline(true);
    }
  }, [showTimeline, setShowTimeline]);

  // Subscribe to timestamps + per-iteration durations so the timeline rerenders when they change
  const soundTimestamps         = useAudioControlsStore((s) => s.soundTimestamps);
  const soundIterationDurations = useAudioControlsStore((s) => s.soundIterationDurations);
  const isBakingSchedule        = useAudioControlsStore((s) => s.isBakingSchedule);
  const iterationLinks          = useAudioControlsStore((s) => s.iterationLinks);
  const soundBufferDurations    = useAudioControlsStore((s) => s.soundBufferDurations);
  const soundLoopable           = useAudioControlsStore((s) => s.soundLoopable);
  const excludedIterations      = useAudioControlsStore((s) => s.excludedIterations);
  const exclusionReasons        = useAudioControlsStore((s) => s.exclusionReasons);
  const iterationTrims          = useAudioControlsStore((s) => s.iterationTrims);
  const setIterationLink      = useAudioControlsStore((s) => s.setIterationLink);
  const soundConfigs          = useSoundscapeStore((s) => s.soundConfigs);
  // Scene sound groups: the export resolves their mute / solo and adds their fader like live playback.
  const muteSoloGroups        = useMuteSoloGroups();
  const groupVolumesDb        = useAudioControlsStore((s) => s.groupVolumesDb);

  // ============================================================================
  // Effect - Update Timeline (debounced)
  // ============================================================================
  useEffect(() => {
    if (!soundscapeData || soundscapeData.length === 0) {
      setTimelineSounds([]);
      setSoundMetadataReady(false);
      return;
    }

    const timeoutId = setTimeout(() => {
      const { coordinator } = useSpeckleEngineStore.getState();
      const soundSphereManager = coordinator?.getSoundSphereManager();

      if (soundSphereManager) {
        const soundMetadata = soundSphereManager.getAllAudioSources();
        const generatedPrompts = soundscapeData.filter((s: any) => !s.isPending);
        const generatedPromptCount = new Set(generatedPrompts.map((s: any) => s.prompt_index ?? 0)).size;

        console.log('[useSpeckleTimeline] soundMetadata.size:', soundMetadata.size,
          'soundscapeData.length:', soundscapeData?.length ?? 0,
          'generatedPromptCount:', generatedPromptCount,
          'generatedTotal:', generatedPrompts.length);

        if (generatedPromptCount === 0 || (soundMetadata && soundMetadata.size >= generatedPromptCount)) {
          console.log('[useSpeckleTimeline] condition met, extracting...');
          const sounds = extractTimelineSoundsFromData(
            soundMetadata,
            timelineDurationMs,
            soundscapeData ?? undefined,
            soundTrims,
            soundTimestamps,
            soundIterationDurations,
            iterationLinks,
            excludedIterations,
            exclusionReasons,
            iterationTrims,
          );
          console.log('[useSpeckleTimeline] extracted', sounds.length, 'sounds');
          setTimelineSounds(sounds);
          setSoundMetadataReady(true);
        } else {
          console.log('[useSpeckleTimeline] NOT ready — soundMetadata.size',
            soundMetadata.size, '< generatedPromptCount', generatedPromptCount);
          setSoundMetadataReady(false);
        }
      }
    }, UI_TIMING.UPDATE_DEBOUNCE_MS);

    return () => clearTimeout(timeoutId);
    // soundMetadataReady is included so the effect re-runs when polling marks it ready.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [soundscapeData, selectedVariants, soundTrims, soundMetadataReady, timelineDurationMs, soundTimestamps, soundIterationDurations, isBakingSchedule, iterationLinks, soundBufferDurations, excludedIterations, exclusionReasons, iterationTrims]);

  // ============================================================================
  // Effect - Poll for Sound Metadata Readiness
  // ============================================================================
  useEffect(() => {
    if (!isViewerReady || !soundscapeData || soundscapeData.length === 0) return;
    if (soundMetadataReady) return;

    const intervalId = setInterval(() => {
      const { coordinator } = useSpeckleEngineStore.getState();
      const soundSphereManager = coordinator?.getSoundSphereManager();
      if (soundSphereManager) {
        const soundMetadata = soundSphereManager.getAllAudioSources();
        const generatedSounds = soundscapeData.filter((s: any) => !(s as any).isPending);
        // Wait for ALL variant sources to be loaded (not just one per prompt),
        // so that per-iteration variant waveform URLs resolve correctly.
        if (generatedSounds.length === 0 || (soundMetadata && soundMetadata.size >= generatedSounds.length)) {
          setSoundMetadataReady(true);
          clearInterval(intervalId);
        }
      }
    }, 500);

    return () => clearInterval(intervalId);
  }, [isViewerReady, soundscapeData, soundMetadataReady]);

  // ============================================================================
  // Effect - Auto-link unlinked iterations to entity 1 when sound has multiple entities
  // ============================================================================
  useEffect(() => {
    if (timelineSounds.length === 0) return;

    for (const sound of timelineSounds) {
      const configIdx = sound.cardIndex ?? sound.promptIndex;
      if (configIdx === undefined) continue;

      const config = soundConfigs[configIdx];
      if (!config?.entities || config.entities.length <= 1) continue;

      const firstEntity = config.entities[0];
      const entityPosition: [number, number, number] | undefined =
        firstEntity.bounds?.center
          ? [firstEntity.bounds.center[0], firstEntity.bounds.center[1], firstEntity.bounds.center[2]]
          : firstEntity.position && firstEntity.position.length >= 3
            ? [firstEntity.position[0], firstEntity.position[1], firstEntity.position[2]]
            : undefined;

      const nodeId = firstEntity.nodeId || firstEntity.id;
      if (!nodeId) continue;

      for (let i = 0; i < sound.scheduledIterations.length; i++) {
        const originalIdx = sound.scheduledIterationOriginalIndices?.[i] ?? i;
        const linkKey = `${sound.id}-${originalIdx}`;
        const existingLink = iterationLinks[linkKey];
        if (existingLink?.entityNodeId) continue;

        setIterationLink(sound.id, originalIdx, {
          entityNodeId: nodeId,
          entityPosition,
          entityIndex: 0,
        });
      }
    }
    // Intentionally exclude iterationLinks from deps to avoid re-running after each set.
    // The existingLink check prevents re-linking already-linked iterations.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timelineSounds, soundConfigs, setIterationLink]);

  // Auto-open the timeline whenever sounds become available,
  // but only if the user hasn't explicitly closed it.
  useEffect(() => {
    const shouldAutoOpen = timelineSounds.length > 0 && !userClosedTimelineRef.current;
    if (shouldAutoOpen) {
      setShowTimeline(true);
    }
  }, [timelineSounds.length]);

  // ============================================================================
  // Callback - Refresh Timeline
  // ============================================================================
  const handleRefreshTimeline = useCallback(() => {
    const { coordinator } = useSpeckleEngineStore.getState();
    const soundSphereManager = coordinator?.getSoundSphereManager();
    if (!soundSphereManager) return;

    const soundMetadata = soundSphereManager.getAllAudioSources();
    if (soundMetadata && soundMetadata.size > 0) {
      const sounds = extractTimelineSoundsFromData(
        soundMetadata,
        timelineDurationMs,
        soundscapeData ?? undefined,
        soundTrims,
        soundTimestamps,
        soundIterationDurations,
        iterationLinks,
        excludedIterations,
        exclusionReasons,
        iterationTrims,
      );
      setTimelineSounds(sounds);
      console.log('[useSpeckleTimeline] 🔄 Timeline refreshed:', sounds.length, 'sounds');
    }
  }, [soundTrims, soundscapeData, timelineDurationMs, soundTimestamps, soundIterationDurations, iterationLinks, excludedIterations, exclusionReasons, iterationTrims]);

  // ============================================================================
  // Callback - Download Soundscape as WAV
  // ============================================================================
  const handleDownloadTimeline = useCallback(async (format: ExportFormat) => {
    if (!audioOrchestrator || timelineSounds.length === 0) {
      console.warn('[useSpeckleTimeline] Cannot export: no orchestrator or no timeline sounds');
      return;
    }

    const { setExporting } = useTransportTimeStore.getState();
    setExporting(true);
    try {
      const exportState = audioOrchestrator.getExportState();

      // Same gains as live playback (useSpeckleAudioSync): dB(A) at 1 m → playback gain.
      // The group fader adds its relative dB to the level.
      const levelOf = levelResolver(
        soundscapeData ?? [], soundVolumes, legacyDbfsToDbA(globalBaseDbfs),
        (pi) => groupVolumeOffsetDb(muteSoloGroups.groupOfPrompt, pi, groupVolumesDb),
      );
      const soundGains = new Map<string, number>();
      timelineSounds.forEach((ts) => {
        const soundEvent = soundscapeData?.find((s) => s.id === ts.id);
        const level = levelOf(ts.id) ?? legacyDbfsToDbA(globalBaseDbfs);
        soundGains.set(ts.id, playbackGain(level, globalBaseDbfs, soundEvent?.level_profile?.a_correction_db ?? 0));
      });

      const { simulationConfigs, activeSimulationIndex } = useAcousticsSimulationStore.getState();
      const activeSimulation =
        activeSimulationIndex !== null ? simulationConfigs[activeSimulationIndex] : null;

      // Use live camera orientation when in FPS mode (receiver card expanded)
      // so the exported ambisonic field matches what the user hears live.
      const { currentCameraOrientation } = useSpeckleEngineStore.getState();

      const config: SoundscapeExportConfig = {
        ...exportState,
        exportFormat: format,
        listenerOrientation: isFirstPersonMode
          ? currentCameraOrientation
          : exportState.listenerOrientation,
        globalListenerOrientation: isFirstPersonMode
          ? undefined
          : listenerOrientation,
        soundGains,
        masterVolume: useAudioControlsStore.getState().masterVolume,
        listeningGainDb: useAudioControlsStore.getState().listeningGainDb,
        mutedSounds,
        soloedSounds,
        muteSoloGroups,
        soundTrims,
        iterationTrims,
        soundLoopable,
        iterationLinks,
        // Same per-occurrence pitch / level variation as live playback.
        iterationVariations: useAudioControlsStore.getState().iterationVariations,
        soundVariationModes: useAudioControlsStore.getState().soundVariationModes,
        simulationName: activeSimulation?.display_name ?? null,
        variantEvents: soundscapeData ?? [],
        // Current object positions, so a clip linked to an entity exports where it plays.
        entitiesByCard: useSoundscapeStore.getState().soundConfigs.map((config) => config.entities),
        // Same per-track global flags as live playback (set by useSpeckleAudioSync)
        globalSoundIds: new Set(
          timelineSounds.filter((ts) => audioOrchestrator.isSourceGlobal(ts.id)).map((ts) => ts.id),
        ),
      };

      await exportSoundscapeToWav(timelineSounds, timelineDurationMs, config);
      console.log('[useSpeckleTimeline] ✅ Soundscape exported successfully');
    } catch (err) {
      console.error('[useSpeckleTimeline] ❌ Export failed:', err);
      throw err;
    } finally {
      setExporting(false);
    }
  }, [
    audioOrchestrator,
    timelineSounds,
    timelineDurationMs,
    soundscapeData,
    soundVolumes,
    globalBaseDbfs,
    mutedSounds,
    soloedSounds,
    muteSoloGroups,
    groupVolumesDb,
    soundTrims,
    iterationTrims,
    iterationLinks,
    soundLoopable,
    listenerOrientation,
    isFirstPersonMode,
  ]);

  return {
    timelineSounds,
    soundMetadataReady,
    showTimeline,
    setShowTimeline,
    handleRefreshTimeline,
    handleDownloadTimeline,
    isBakingSchedule,
    handleCloseTimeline,
    handleToggleTimeline,
  };
}
