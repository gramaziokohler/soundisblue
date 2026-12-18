'use client';

/**
 * Hooks for the live STI and SPL at a run's listeners (lib/acoustics/speech-metrics.ts): the active
 * sound scene with its levels, mute / solo, categories and timeline, mapped to the run's simulated
 * sources, and the metrics at every listener of the run. A fader, mute, solo, category or timeline
 * change only recomputes numbers; the run's pairs (`speech_transfer`) never change.
 */

import { useMemo } from 'react';
import { useAudioControlsStore, useSoundscapeStore, useUIStore } from '@/store';
import { soundsAtSources } from '@/lib/acoustics/grid-heatmap';
import {
  listenerMetricsAt,
  metricSoundsOf,
  prepareListenerScene,
  silencedSoundIds,
  type ListenerMetrics,
  type ListenerScene,
  type MetricSceneSound,
} from '@/lib/acoustics/speech-metrics';
import { soundsInActiveScene } from '@/lib/audio/utils/mute-solo';
import { groupVolumeOffsetDb } from '@/lib/audio/utils/scene-groups';
import { legacyDbfsToDbA, levelResolver } from '@/lib/audio/utils/calibrated-level';
import { useMuteSoloGroups } from '@/hooks/useMuteSoloGroups';
import { pairMetricsKey } from '@/utils/acousticMetrics';
import { gridPointOf } from '@/utils/gridListenerPoints';
import type { IRMetricBlocks, SourceReceiverIRMapping, SpeechTransfer } from '@/types/audio';

/** The fields of a soundscape event the listener metrics read (the store types them loosely). */
interface SceneSound extends MetricSceneSound {
  position: [number, number, number];
  /** Level in dB(A) at 1 m. */
  level_dba?: number;
}

/** Sounds of the active sound scene (every one: mute / solo are applied live, not at run time). */
function useSceneSounds(): SceneSound[] {
  const soundscapeData = useSoundscapeStore((s) => s.soundscapeData) as SceneSound[] | null;
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  return useMemo(
    () => soundsInActiveScene(soundscapeData ?? [], soundConfigs ?? [], activeSoundParentIndex)
      .filter((s) => !s.isPending && Array.isArray(s.position) && s.position.length === 3),
    [soundscapeData, soundConfigs, activeSoundParentIndex],
  );
}

/**
 * The active scene prepared for the listener metrics of a run: its audible sounds at the run's
 * simulated sources (`sourcePositions`, by position as the audio engine resolves them; `soundToPosKey`:
 * each sound's own source at run time), each at the level playback gives it. Null without positions.
 */
export function useListenerScene(
  sourcePositions: Readonly<Record<string, [number, number, number]>> | null | undefined,
  soundToPosKey: Readonly<Record<string, string>> | undefined,
): ListenerScene | null {
  const soundVolumes = useAudioControlsStore((s) => s.soundVolumes);
  const globalBaseDbfs = useAudioControlsStore((s) => s.globalBaseDbfs);
  const mutedSounds = useAudioControlsStore((s) => s.mutedSounds);
  const soloedSounds = useAudioControlsStore((s) => s.soloedSounds);
  const selectedVariants = useAudioControlsStore((s) => s.selectedVariants);
  const groupVolumesDb = useAudioControlsStore((s) => s.groupVolumesDb);
  const timelineDurationMs = useAudioControlsStore((s) => s.timelineDurationMs);
  const soundTimestamps = useAudioControlsStore((s) => s.soundTimestamps);
  const soundIterationDurations = useAudioControlsStore((s) => s.soundIterationDurations);
  const soundBufferDurations = useAudioControlsStore((s) => s.soundBufferDurations);
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  const muteSoloGroups = useMuteSoloGroups();
  const sounds = useSceneSounds();
  return useMemo(() => {
    if (!sourcePositions) return null;
    const sourceOf: Record<string, string> = {};
    for (const [sourceId, ids] of Object.entries(soundsAtSources(sourcePositions, sounds, soundToPosKey))) {
      for (const id of ids) sourceOf[id] = sourceId;
    }
    const silenced = silencedSoundIds(sounds, mutedSounds, soloedSounds, muteSoloGroups, selectedVariants);
    // The same level as playback (useSpeckleAudioSync): a sound without one plays at its file level,
    // and its group fader adds on top.
    const levelOf = levelResolver(
      sounds, soundVolumes, legacyDbfsToDbA(globalBaseDbfs),
      (pi) => groupVolumeOffsetDb(muteSoloGroups.groupOfPrompt, pi, groupVolumesDb),
    );
    const timeline = {
      sceneSec: timelineDurationMs / 1000,
      timestamps: soundTimestamps,
      iterationDurations: soundIterationDurations,
      bufferDurations: soundBufferDurations,
    };
    return prepareListenerScene(metricSoundsOf(sounds, soundConfigs ?? [], silenced, levelOf, sourceOf, timeline), timeline.sceneSec);
  }, [
    sourcePositions, soundToPosKey, sounds, soundConfigs, soundVolumes, globalBaseDbfs, mutedSounds, soloedSounds,
    muteSoloGroups, groupVolumesDb, selectedVariants, timelineDurationMs, soundTimestamps, soundIterationDurations,
    soundBufferDurations,
  ]);
}

/** One listener of the run with its live metrics. */
interface ListenerRow {
  receiverId: string;
  metrics: ListenerMetrics;
}

export interface ListenerMetricsState {
  /** False for a run from before the pairs stored their speech transfer: re-run to get STI and SPL. */
  available: boolean;
  rows: ListenerRow[];
  /** Mean over the listeners that have a value. */
  headline: { sti: number | null; spl: number | null };
}

const mean = (values: Array<number | null>): number | null => {
  const finite = values.filter((v): v is number => v !== null && Number.isFinite(v));
  return finite.length ? finite.reduce((a, b) => a + b, 0) / finite.length : null;
};

/**
 * Live STI and SPL at every listener of a run (grid points excepted: the heatmap shows them). A pair's
 * speech transfer is the one of the IR the card plays (`mapping`), else the run's (`pairs`, keyed
 * `pairMetricsKey`). Null without a scene or without any listener.
 */
export function useListenerMetrics(
  scene: ListenerScene | null,
  pairs: Readonly<Record<string, IRMetricBlocks>>,
  mapping: SourceReceiverIRMapping | undefined,
): ListenerMetricsState | null {
  return useMemo(() => {
    if (!scene) return null;
    const receivers: string[] = [];
    const seen = new Set<string>();
    const add = (receiverId: string) => {
      if (seen.has(receiverId) || gridPointOf(receiverId)) return;
      seen.add(receiverId);
      receivers.push(receiverId);
    };
    for (const key of Object.keys(pairs)) add(key.split('::')[1] ?? '');
    for (const byReceiver of Object.values(mapping ?? {})) for (const receiverId of Object.keys(byReceiver)) add(receiverId);
    const listeners = receivers.filter(Boolean);
    if (listeners.length === 0) return null;

    const transferOf = (sourceId: string, receiverId: string): SpeechTransfer | null =>
      mapping?.[sourceId]?.[receiverId]?.speech_transfer ?? pairs[pairMetricsKey(sourceId, receiverId)]?.speech_transfer ?? null;
    const available = listeners.some((r) => Object.keys(pairs).some((key) => key.endsWith(`::${r}`) && !!pairs[key].speech_transfer))
      || listeners.some((r) => Object.values(mapping ?? {}).some((byReceiver) => !!byReceiver[r]?.speech_transfer));
    const rows = listeners.map((receiverId) => ({
      receiverId,
      metrics: listenerMetricsAt(scene, (sourceId) => transferOf(sourceId, receiverId)),
    }));
    return {
      available,
      rows,
      headline: { sti: mean(rows.map((r) => r.metrics.sti)), spl: mean(rows.map((r) => r.metrics.spl)) },
    };
  }, [scene, pairs, mapping]);
}
