'use client';

/** Hook exposing the mute and solo state of the active sound scene's tracks for the DAW and sound cards. */

import { useMemo } from 'react';
import { useAudioControlsStore, useSoundscapeStore, useUIStore } from '@/store';
import {
  computeMuteSolo,
  isTrackMuted,
  isTrackSoloed,
  soundsInActiveScene,
  type MuteSoloSound,
  type MuteSoloState,
} from '@/lib/audio/utils/mute-solo';
import { useMuteSoloGroups } from '@/hooks/useMuteSoloGroups';

export interface UseMuteSoloResult {
  /** Derived state for the active sound scene (see computeMuteSolo). */
  state: MuteSoloState;
  /** Generated sounds of the active sound scene (the mute/solo scope). */
  sceneSounds: MuteSoloSound[];
  /** DAW "M" button state for the track of `soundId`. */
  isMuted: (soundId: string) => boolean;
  /** DAW "S" button state for the track of `soundId`. */
  isSoloed: (soundId: string) => boolean;
  /** Whether `soundId` is silent (muted, or soloed out). Drives every dimmed look. */
  isSilenced: (soundId: string) => boolean;
  /** Whether a prompt's track is silent (spheres and cards are keyed by prompt). */
  isPromptSilenced: (promptIndex: number) => boolean;
  /** Group "M" button state (`sceneGroupKey(sceneId, groupId)`). */
  isGroupMuted: (key: string) => boolean;
  /** Group "S" button state. */
  isGroupSoloed: (key: string) => boolean;
  toggleGroupMute: (key: string) => void;
  toggleGroupSolo: (key: string) => void;
}

/**
 * The single read path for mute/solo in React. Every component that shows a
 * muted / soloed / dimmed look reads it here, scoped to the active sound scene,
 * so what is shown always matches what useSpeckleAudioSync makes the audio
 * engine play.
 *
 * Usage:
 * ```tsx
 * const muteSolo = useMuteSolo();
 * <DAWTrackHead isMuted={muteSolo.isMuted(sound.id)} ... />
 * ```
 */
export function useMuteSolo(): UseMuteSoloResult {
  const mutedSounds = useAudioControlsStore((s) => s.mutedSounds);
  const soloedSounds = useAudioControlsStore((s) => s.soloedSounds);
  const generatedSounds = useSoundscapeStore((s) => s.generatedSounds) as MuteSoloSound[];
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  const groups = useMuteSoloGroups();

  return useMemo(() => {
    const sceneSounds = soundsInActiveScene(generatedSounds ?? [], soundConfigs, activeSoundParentIndex);
    const state = computeMuteSolo(sceneSounds, mutedSounds, soloedSounds, groups);
    const { toggleGroupMute, toggleGroupSolo } = useAudioControlsStore.getState();
    return {
      state,
      sceneSounds,
      isMuted: (soundId) => isTrackMuted(state, soundId),
      isSoloed: (soundId) => isTrackSoloed(state, soundId),
      isSilenced: (soundId) => state.silencedIds.has(soundId),
      isPromptSilenced: (promptIndex) => state.silencedPrompts.has(promptIndex),
      // The buttons show the stored intent (a group of another scene keeps its own).
      isGroupMuted: (key) => groups.mutedGroups.has(key),
      isGroupSoloed: (key) => groups.soloedGroups.has(key),
      toggleGroupMute,
      toggleGroupSolo,
    };
  }, [generatedSounds, soundConfigs, activeSoundParentIndex, mutedSounds, soloedSounds, groups]);
}
