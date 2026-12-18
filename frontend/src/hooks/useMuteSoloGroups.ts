'use client';

/** Hooks giving the scene-group input of `computeMuteSolo` and the group of each prompt (group fader). */

import { useMemo } from 'react';
import { useAnalysisStore, useAudioControlsStore, useSoundscapeStore } from '@/store';
import type { MuteSoloGroups } from '@/lib/audio/utils/mute-solo';
import { buildGroupOfPrompt, sceneGroupLayoutKey } from '@/lib/audio/utils/scene-groups';

/**
 * Group key (`sceneId::groupId`) of a prompt's sound card, or null outside any scene. Rebuilt only when the
 * sound cards or the scenes' group layout change, so effects keyed on it do not re-run on every card edit.
 */
function useSceneGroupOfPrompt(): (promptIndex: number) => string | null {
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  // A string selector: the caller re-renders only when a scene id or group id changes, never on other
  // scene-card edits (SpeckleScene reads this through useSpeckleAudioSync).
  const layoutKey = useAnalysisStore((s) => sceneGroupLayoutKey(s.analysisConfigs));
  return useMemo(() => {
    // The live cards hold the layout `layoutKey` describes (it is in the deps for that reason).
    const { analysisConfigs } = useAnalysisStore.getState();
    return buildGroupOfPrompt(soundConfigs, analysisConfigs);
  }, [soundConfigs, layoutKey]);
}

/** The group mute / solo state for `computeMuteSolo`, over every scene (each reader passes its own scope). */
export function useMuteSoloGroups(): MuteSoloGroups {
  const groupOfPrompt = useSceneGroupOfPrompt();
  const mutedGroups = useAudioControlsStore((s) => s.mutedGroups);
  const soloedGroups = useAudioControlsStore((s) => s.soloedGroups);
  return useMemo(() => ({ groupOfPrompt, mutedGroups, soloedGroups }), [groupOfPrompt, mutedGroups, soloedGroups]);
}
