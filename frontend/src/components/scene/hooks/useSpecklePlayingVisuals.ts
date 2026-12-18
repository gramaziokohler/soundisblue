/** Hook that feeds the currently playing sounds and their levels to the sound spheres for realtime pulse and light visuals. */

import { useEffect, useRef } from 'react';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
import { useAudioControlsStore } from '@/store';
import { getPreviewLevel } from '@/lib/audio/previewRegistry';
import { computeMuteSolo } from '@/lib/audio/utils/mute-solo';
import { useMuteSoloGroups } from '@/hooks/useMuteSoloGroups';
import type { AudioOrchestrator } from '@/lib/audio/AudioOrchestrator';
import type { SoundEvent } from '@/types';
import { DARK_MODE } from '@/utils/constants';

/** Level sampling cadence (ms) — ~30 Hz is smooth without per-frame audio reads. */
const SAMPLE_INTERVAL_MS = 33;

/**
 * Realtime playing visuals.
 *
 * Publishes the currently-playing prompt set + per-prompt level to the
 * SoundSphereManager every sampled frame. In dark mode the manager also uses
 * this to modulate each sound's point-light intensity and to promote only the
 * playing lights (bounded by the shadow budget), which is what keeps multiple
 * sources from tanking the frame rate. The sphere scale "pulse" itself is
 * applied by the manager's per-frame screen-space update, so it works in every
 * view mode.
 *
 * Sources:
 *  - DAW timeline → AudioOrchestrator voices (exact getPlayingSourceIds).
 *  - Single card preview → WaveSurfer decode-buffer RMS (previewRegistry).
 */
export function useSpecklePlayingVisuals({
  isViewerReady,
  audioOrchestrator,
  showPlayingHighlight,
  isDarkMode,
  soundscapeData,
  previewingSoundId,
}: {
  isViewerReady: boolean;
  audioOrchestrator: AudioOrchestrator | null;
  /** Advanced Settings → Display. When false, highlight only runs in dark mode. */
  showPlayingHighlight: boolean;
  /** Dark mode always runs the light reactivity, regardless of the toggle. */
  isDarkMode: boolean;
  soundscapeData: SoundEvent[] | null;
  previewingSoundId: string | null;
}) {
  const rafRef = useRef<number | null>(null);
  const lastSampleRef = useRef(0);
  const hadPlayingRef = useRef(false);
  const lastLevelsRef = useRef<Map<number, number>>(new Map());

  // Track-level mute/solo. A muted (or non-soloed while solo is active) track
  // must not drive the sphere scale pulse nor its dark-mode point light, even
  // though its source is still technically "playing" in the orchestrator
  // (mute is applied as a zero gain, so getPlayingSourceIds still reports it).
  const mutedSounds = useAudioControlsStore((s) => s.mutedSounds);
  const soloedSounds = useAudioControlsStore((s) => s.soloedSounds);
  const muteSoloGroups = useMuteSoloGroups();

  useEffect(() => {
    if (!isViewerReady) return;

    const { coordinator, viewer } = useSpeckleEngineStore.getState();
    const soundSphereManager = coordinator?.getSoundSphereManager();
    if (!soundSphereManager || !viewer) return;

    const highlightEnabled = isDarkMode || showPlayingHighlight;

    // sound id → prompt index. Variants collapse to one sphere/prompt.
    const idToPrompt = new Map<string, number>();
    (soundscapeData ?? []).forEach((s) => {
      if ((s as { isPending?: boolean }).isPending) return;
      idToPrompt.set(s.id, (s as { prompt_index?: number }).prompt_index ?? 0);
    });

    // Silenced tracks (muted / soloed out) never pulse nor light — same
    // resolution as the audio engine (useSpeckleAudioSync).
    const { silencedPrompts } = computeMuteSolo(soundscapeData ?? [], mutedSounds, soloedSounds, muteSoloGroups);

    const clearAll = () => {
      soundSphereManager.setIdleLightsOff(false);
      soundSphereManager.setPlayingPrompts([], new Map());
      soundSphereManager.getSoundSphereMeshes().forEach((mesh) => {
        const id = mesh.userData.soundEvent?.id as string | undefined;
        if (id) soundSphereManager.setSoundLightReactive(id, false, 0);
      });
      (soundscapeData ?? []).forEach((s) => {
        if (s.entity_index !== undefined) {
          soundSphereManager.setSoundLightReactive(s.id, false, 0);
        }
      });
      soundSphereManager.setShadowCasters([]);
    };

    // No highlight anywhere → make sure any previously applied state is reset once.
    if (!highlightEnabled) {
      clearAll();
      hadPlayingRef.current = false;
      viewer.requestRender();
      return;
    }

    const tick = (now: number) => {
      rafRef.current = requestAnimationFrame(tick);
      if (now - lastSampleRef.current < SAMPLE_INTERVAL_MS) return;
      lastSampleRef.current = now;

      const playingIds = new Set<string>();
      if (audioOrchestrator) {
        audioOrchestrator.getPlayingSourceIds().forEach((id) => playingIds.add(id));
      }
      // Card preview is the one currently-previewing sound (WaveSurfer path).
      if (previewingSoundId) playingIds.add(previewingSoundId);

      const promptLevels = new Map<number, number>();
      let audiblePlayingCount = 0;
      playingIds.forEach((id) => {
        const promptIdx = idToPrompt.get(id);
        if (promptIdx === undefined) return;
        // Muted / non-soloed tracks stay silent: no pulse, no light.
        if (silencedPrompts.has(promptIdx)) return;
        audiblePlayingCount++;

        let level: number;
        if (id === previewingSoundId) {
          level = getPreviewLevel(id);
        } else if (audioOrchestrator?.hasSource(id)) {
          level = audioOrchestrator.getSourceLevel(id);
        } else {
          level = getPreviewLevel(id);
        }

        const prev = promptLevels.get(promptIdx) ?? 0;
        if (level > prev) promptLevels.set(promptIdx, level);
      });

      const playingPrompts = new Set(promptLevels.keys());
      soundSphereManager.setPlayingPrompts(playingPrompts, promptLevels);
      // While anything is sounding, hide every non-playing light so the scene
      // goes dark and only the active source(s) remain lit.
      soundSphereManager.setIdleLightsOff(audiblePlayingCount > 0);

      // Lights: mesh lights are keyed by the visible variant's id; entity/marker
      // lights by the sound id. Promote only playing lights to shadow casters.
      // (Light mute flags are owned by SoundSphereManager.setSilencedPrompts,
      // which also applies them to lights created later.)
      const shadowCasters: string[] = [];
      soundSphereManager.getSoundSphereMeshes().forEach((mesh) => {
        const ev = mesh.userData.soundEvent as SoundEvent | undefined;
        const id = ev?.id;
        if (!id) return;
        const promptIdx = (ev as { prompt_index?: number } | undefined)?.prompt_index ?? 0;
        const playing = playingPrompts.has(promptIdx);
        soundSphereManager.setSoundLightReactive(id, playing, promptLevels.get(promptIdx) ?? 0);
        if (playing) shadowCasters.push(id);
      });
      (soundscapeData ?? []).forEach((s) => {
        if (s.entity_index === undefined) return;
        const promptIdx = (s as { prompt_index?: number }).prompt_index ?? 0;
        const playing = playingPrompts.has(promptIdx);
        soundSphereManager.setSoundLightReactive(s.id, playing, promptLevels.get(promptIdx) ?? 0);
        if (playing) shadowCasters.push(s.id);
      });
      soundSphereManager.setShadowCasters(shadowCasters);

      const anyPlaying = playingPrompts.size > 0;
      // Redraw only when the pulse / lights actually change: the sphere pulse is
      // driven purely by these levels, so an unchanged level set looks identical.
      const prevLevels = lastLevelsRef.current;
      let levelsChanged = prevLevels.size !== promptLevels.size;
      if (!levelsChanged) {
        for (const [idx, level] of promptLevels) {
          const prev = prevLevels.get(idx);
          if (prev === undefined || Math.abs(prev - level) > DARK_MODE.PLAYING_VISUALS_RENDER_EPSILON) {
            levelsChanged = true;
            break;
          }
        }
      }
      if (levelsChanged) lastLevelsRef.current = promptLevels;
      // Always render the tick playback stops on (resets pulse + lights).
      if ((anyPlaying && levelsChanged) || (!anyPlaying && hadPlayingRef.current)) viewer.requestRender();
      hadPlayingRef.current = anyPlaying;
    };

    rafRef.current = requestAnimationFrame(tick);

    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
      clearAll();
      hadPlayingRef.current = false;
      lastLevelsRef.current = new Map(); // next run's first tick always renders
      useSpeckleEngineStore.getState().viewer?.requestRender();
    };
  }, [isViewerReady, audioOrchestrator, showPlayingHighlight, isDarkMode, soundscapeData, previewingSoundId, mutedSounds, soloedSounds, muteSoloGroups]);
}
