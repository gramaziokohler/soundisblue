'use client';

/** Hook computing the source levels of the active sound scene's sounds, with mute and solo applied live. */

import { useMemo } from 'react';
import { useAudioControlsStore, useSoundscapeStore, useUIStore } from '@/store';
import { sourceLevelsOf } from '@/lib/acoustics/source-levels';
import { computeMuteSolo, soundsInActiveScene } from '@/lib/audio/utils/mute-solo';
import { groupVolumeOffsetDb } from '@/lib/audio/utils/scene-groups';
import { useMuteSoloGroups } from '@/hooks/useMuteSoloGroups';
import { collapseVariantsToOne } from '@/utils/positionKey';
import { DEFAULT_DBFS } from '@/utils/constants';
import type { SoundDirectivity } from '@/types/directivity';

/** The fields of a soundscape event a source level reads (the store types them loosely). */
export interface SceneSound {
  id: string;
  position: [number, number, number];
  prompt_index?: number;
  copy_index?: number;
  directivity?: SoundDirectivity;
  isPending?: boolean;
  volume_dbfs?: number;
}

/** Sounds of the active sound scene (every one: mute / solo are applied live, not at run time). */
export function useSceneSounds(): SceneSound[] {
  const soundscapeData = useSoundscapeStore((s) => s.soundscapeData) as SceneSound[] | null;
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  return useMemo(
    () => soundsInActiveScene(soundscapeData ?? [], soundConfigs ?? [], activeSoundParentIndex)
      .filter((s) => !s.isPending && Array.isArray(s.position) && s.position.length === 3),
    [soundscapeData, soundConfigs, activeSoundParentIndex],
  );
}

/** Fader level of a sound, as the audio engine plays it (sound-card / DAW volume, plus its group fader). */
function volumeResolver(
  sounds: readonly SceneSound[],
  soundVolumes: Readonly<Record<string, number>>,
  groupOfPrompt: (promptIndex: number) => string | null,
  groupVolumesDb: Readonly<Record<string, number>>,
): (soundId: string) => number | undefined {
  const byId = new Map(sounds.map((s) => [s.id, s]));
  // A fader moved on one variant applies to the whole prompt (useSpeckleAudioSync).
  const promptOverride = new Map<number, number>();
  for (const s of sounds) {
    const v = soundVolumes[s.id];
    if (v !== undefined && s.prompt_index != null && !promptOverride.has(s.prompt_index)) promptOverride.set(s.prompt_index, v);
  }
  return (id) => {
    const sound = byId.get(id);
    if (!sound) return undefined;
    const trackDb = soundVolumes[id]
      ?? (sound.prompt_index != null ? promptOverride.get(sound.prompt_index) : undefined)
      ?? sound.volume_dbfs
      ?? DEFAULT_DBFS;
    return trackDb + groupVolumeOffsetDb(groupOfPrompt, sound.prompt_index, groupVolumesDb);
  };
}

/**
 * Live level (dB re 1 m) of every simulated source of a run, from the sounds it stands for
 * (`sourceSounds`: source id → sound ids): each sound's volume, with muted / not-soloed sounds and
 * unselected variants silent; null for a source with no audible sound. Null without a mapping.
 */
export function useSourceLevels(sourceSounds: Readonly<Record<string, readonly string[]>> | null): Record<string, number | null> | null {
  const soundVolumes = useAudioControlsStore((s) => s.soundVolumes);
  const mutedSounds = useAudioControlsStore((s) => s.mutedSounds);
  const soloedSounds = useAudioControlsStore((s) => s.soloedSounds);
  const selectedVariants = useAudioControlsStore((s) => s.selectedVariants);
  const groupVolumesDb = useAudioControlsStore((s) => s.groupVolumesDb);
  const muteSoloGroups = useMuteSoloGroups();
  const sounds = useSceneSounds();
  return useMemo(() => {
    if (!sourceSounds) return null;
    const { silencedIds } = computeMuteSolo(sounds, mutedSounds, soloedSounds, muteSoloGroups);
    // Only the selected variant of a prompt plays: the others count as silent.
    const playing = new Set(collapseVariantsToOne(sounds, selectedVariants).map((s) => s.id));
    const silent = new Set<string>(silencedIds);
    for (const s of sounds) if (!playing.has(s.id)) silent.add(s.id);
    return sourceLevelsOf(
      sourceSounds, volumeResolver(sounds, soundVolumes, muteSoloGroups.groupOfPrompt, groupVolumesDb), silent,
    );
  }, [sourceSounds, sounds, soundVolumes, mutedSounds, soloedSounds, muteSoloGroups, groupVolumesDb, selectedVariants]);
}
