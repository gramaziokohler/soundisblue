/** Hook fetching the level profile of every sound that has none, after a scene load or a new sound. */

import { useEffect, useRef } from 'react';
import { useSoundscapeStore } from '@/store';
import { apiService } from '@/services/api';
import { soundUrlsWithoutProfile } from '@/lib/audio/utils/calibrated-level';
import { useCanEdit } from '@/hooks/useCanEdit';
import { LEVEL_PROFILE } from '@/utils/constants';

/**
 * Asks the backend for the level profile (A-weighted correction, octave spectrum) of each sound
 * file without one, and stores it on every sound event that plays that file. Runs once the saved
 * scene is restored (`ready`) and again whenever sounds are added (generation, upload, library).
 * Each file is asked once per page: a file the backend cannot measure stays without a profile
 * (playback then uses no A correction). Not in the read-only share view.
 */
export function useLevelProfiles(ready: boolean): void {
  const canEdit = useCanEdit();
  const generatedSounds = useSoundscapeStore((s) => s.generatedSounds);
  const soundscapeData = useSoundscapeStore((s) => s.soundscapeData);
  const asked = useRef(new Set<string>());

  useEffect(() => {
    if (!ready || !canEdit) return;
    const urls = soundUrlsWithoutProfile([...generatedSounds, ...(soundscapeData ?? [])], asked.current);
    if (urls.length === 0) return;
    urls.forEach((url) => asked.current.add(url));
    for (let i = 0; i < urls.length; i += LEVEL_PROFILE.BATCH_FILES) {
      const batch = urls.slice(i, i + LEVEL_PROFILE.BATCH_FILES);
      apiService
        .getLevelProfiles(batch)
        .then((profiles) => {
          const store = useSoundscapeStore.getState();
          const events = [...store.generatedSounds, ...(store.soundscapeData ?? [])];
          const patched = new Set<string>();
          for (const event of events) {
            const profile = profiles[event.url];
            if (!profile || event.level_profile || patched.has(event.id)) continue;
            patched.add(event.id);
            store.patchSoundEvent(event.id, { level_profile: profile });
          }
        })
        .catch((error: unknown) => console.warn('Level profiles not measured:', error));
    }
  }, [ready, canEdit, generatedSounds, soundscapeData]);
}
