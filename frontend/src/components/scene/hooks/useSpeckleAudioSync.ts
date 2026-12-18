/** Hook that applies sound volumes, mute/solo and global-source settings from the stores to the audio orchestrator. */

import { useEffect } from 'react';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { useAudioControlsStore } from '@/store/audioControlsStore';
import { useSoundscapeStore } from '@/store/soundscapeStore';
import { legacyDbfsToDbA, levelResolver, playbackGain } from '@/lib/audio/utils/calibrated-level';
import { computeMuteSolo } from '@/lib/audio/utils/mute-solo';
import { groupVolumeOffsetDb } from '@/lib/audio/utils/scene-groups';
import { useMuteSoloGroups } from '@/hooks/useMuteSoloGroups';
import { isConfigGlobal } from '@/lib/audio/utils/global-source';
import { findCardIndexForSound } from '@/utils/sound-card-match';
import type { SoundEvent } from '@/types';

export function useSpeckleAudioSync({
  audioOrchestrator,
  soundscapeData,
  soundVolumes,
  mutedSounds,
  soloedSounds,
  globalSoundSpeed,
}: {
  audioOrchestrator: any;
  soundscapeData: SoundEvent[] | null;
  soundVolumes: Record<string, number>;
  mutedSounds: Set<string>;
  soloedSounds: Set<string>;
  globalSoundSpeed: number;
}) {
  // Calibration anchor: every generated/processed WAV is normalized to this
  // level, so the playback gain follows from each sound's dB(A) at 1 m
  // (event.level_dba / its fader) relative to it (lib/audio/utils/calibrated-level.ts).
  const globalBaseDbfs = useAudioControlsStore((s) => s.globalBaseDbfs);
  // Scene listening gain on the master bus (before the limiter).
  const listeningGainDb = useAudioControlsStore((s) => s.listeningGainDb);
  // Each background card's own "Global" toggle lives on its config.
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  // Re-run the global sync once the sphere manager exists (it may come up after the data).
  const coordinator = useSpeckleEngineStore((s) => s.coordinator);
  // Scene sound groups: their mute / solo join the resolution, their fader adds on top of each track.
  const muteSoloGroups = useMuteSoloGroups();
  const { groupOfPrompt } = muteSoloGroups;
  const groupVolumesDb = useAudioControlsStore((s) => s.groupVolumesDb);

  // ============================================================================
  // Effect - Apply Levels (dB(A) at 1 m → playback gain)
  // ============================================================================
  useEffect(() => {
    if (audioOrchestrator && soundscapeData) {
      // A track's fader writes soundVolumes keyed by the PRIMARY (lowest copy_index)
      // sound id; an overridden clip plays a sibling, which follows that fader
      // (levelResolver). A sound without a level plays at its file level (unity gain).
      // The group fader is a relative dB offset added to the dB(A) level.
      const levelOf = levelResolver(
        soundscapeData, soundVolumes, legacyDbfsToDbA(globalBaseDbfs),
        (pi) => groupVolumeOffsetDb(groupOfPrompt, pi, groupVolumesDb),
      );
      soundscapeData.forEach((soundEvent) => {
        const level = levelOf(soundEvent.id) ?? legacyDbfsToDbA(globalBaseDbfs);
        const gain = playbackGain(level, globalBaseDbfs, soundEvent.level_profile?.a_correction_db ?? 0);
        audioOrchestrator.setSourceVolume(soundEvent.id, gain);
      });
    }
  }, [soundVolumes, soundscapeData, audioOrchestrator, globalBaseDbfs, groupOfPrompt, groupVolumesDb]);

  useEffect(() => {
    audioOrchestrator?.setListeningGainDb(listeningGainDb);
  }, [audioOrchestrator, listeningGainDb]);

  // ============================================================================
  // Effect - Push Mute/Solo State (audio engine + spheres)
  // ============================================================================
  // soundscapeData is the active scene's data (page.tsx filters it with the
  // same isCardInActiveScene predicate useMuteSolo uses), so the engine and
  // the UI resolve mute/solo over the same tracks. The whole silenced set is
  // pushed; the orchestrator and sphere manager keep it and apply it to every
  // source / mesh / light created afterwards.
  useEffect(() => {
    const { silencedIds, silencedPrompts } = computeMuteSolo(soundscapeData ?? [], mutedSounds, soloedSounds, muteSoloGroups);
    audioOrchestrator?.setSilencedSources(silencedIds);
    coordinator?.getSoundSphereManager()?.setSilencedPrompts(silencedPrompts);
  }, [mutedSounds, soloedSounds, muteSoloGroups, soundscapeData, audioOrchestrator, coordinator]);

  // ============================================================================
  // Effect - Global (non-spatial) background sounds
  // ============================================================================
  // Every variant of a background card whose "Global" toggle is on plays as a
  // global bed and its sphere is hidden. Positions are never touched, so turning
  // the toggle off re-spatializes the sound and shows its sphere where it was.
  useEffect(() => {
    if (!soundscapeData) return;
    const globalIds = new Set<string>();
    soundscapeData.forEach((soundEvent) => {
      const config = soundConfigs[findCardIndexForSound(soundEvent, soundConfigs)];
      const isGlobal = isConfigGlobal({
        category: config?.category ?? soundEvent.category,
        global_playback: config?.global_playback,
      });
      audioOrchestrator?.setSourceGlobal(soundEvent.id, isGlobal);
      if (isGlobal) globalIds.add(soundEvent.id);
    });
    coordinator?.getSoundSphereManager()?.setHiddenSounds(globalIds);
  }, [soundConfigs, soundscapeData, audioOrchestrator, coordinator]);

  // ============================================================================
  // Effect - Speed of Sound
  // ============================================================================
  useEffect(() => {
    if (audioOrchestrator) {
      audioOrchestrator.setSpeedOfSound(globalSoundSpeed);
    }
  }, [globalSoundSpeed, audioOrchestrator]);
}
