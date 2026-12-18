/** Hook fetching the level profile of every sound that has none, after a scene load or a new sound. */

import { useEffect, useRef } from 'react';
import { useAudioControlsStore, useSoundscapeStore } from '@/store';
import { apiService } from '@/services/api';
import { applyLevelProfile, soundUrlsWithoutProfile } from '@/lib/audio/utils/calibrated-level';
import { useCanEdit } from '@/hooks/useCanEdit';
import { LEVEL_PROFILE } from '@/utils/constants';

/**
 * Asks the backend for the level profile (A-weighted correction, octave spectrum) of each sound
 * file without one, and stores it on every sound event that plays that file (a level read from a
 * legacy dBFS save moves by the correction, so its balance holds: `applyLevelProfile`). Runs once the saved
 * scene is restored (`ready`) and again whenever sounds are added (generation, upload, library).
 * Each file is asked once per page: a file the backend cannot measure stays without a profile
 * (playback then uses no A correction). The batches go one after another: the backend decodes one
 * request per user at a time and refuses a burst (429), which left most sounds of a large scene
 * without a profile. A batch that fails is asked again with the next change of the sounds.
 * Not in the read-only share view.
 */
export function useLevelProfiles(ready: boolean): void {
  const canEdit = useCanEdit();
  const generatedSounds = useSoundscapeStore((s) => s.generatedSounds);
  const soundscapeData = useSoundscapeStore((s) => s.soundscapeData);
  const asked = useRef(new Set<string>());
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    if (!ready || !canEdit) return;
    const urls = soundUrlsWithoutProfile([...generatedSounds, ...(soundscapeData ?? [])], asked.current);
    if (urls.length === 0) return;
    urls.forEach((url) => asked.current.add(url));
    for (let i = 0; i < urls.length; i += LEVEL_PROFILE.BATCH_FILES) {
      const batch = urls.slice(i, i + LEVEL_PROFILE.BATCH_FILES);
      queue.current = queue.current
        .then(() => apiService.getLevelProfiles(batch))
        .then((profiles) => {
          const store = useSoundscapeStore.getState();
          const audio = useAudioControlsStore.getState();
          const events = [...store.generatedSounds, ...(store.soundscapeData ?? [])];
          const patched = new Set<string>();
          for (const event of events) {
            const profile = profiles[event.url];
            if (!profile || event.level_profile || patched.has(event.id)) continue;
            patched.add(event.id);
            // A level converted from a legacy dBFS save moves by the A correction (same gain).
            const { patch, faderDbA } = applyLevelProfile(event, profile, audio.soundVolumes);
            store.patchSoundEvent(event.id, patch);
            if (faderDbA !== undefined) audio.handleVolumeChange(event.id, faderDbA);
          }
        })
        .catch((error: unknown) => {
          batch.forEach((url) => asked.current.delete(url));
          console.warn('Level profiles not measured:', error);
        });
    }
  }, [ready, canEdit, generatedSounds, soundscapeData]);
}
