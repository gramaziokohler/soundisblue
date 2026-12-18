/**
 * useDirectionalSources
 *
 * How many simulated sources a run would send with a directivity, and how many
 * listeners a wave-based (PFFDTD) run would have to start from: directional
 * sources make PFFDTD run reciprocally — one GPU run per listener, four for FOA.
 * Counts the same sounds the card's run uses: the active sound scene, without
 * muted (or solo-excluded) tracks, one selected variant per prompt.
 *
 * Returns `{ directionalCount, listenerCount, runs(simulationMode) }`.
 */

import { useCallback, useMemo } from 'react';
import {
  useAudioControlsStore,
  useGridListenersStore,
  useReceiversStore,
  useSoundscapeStore,
  useUIStore,
} from '@/store';
import { countDirectionalSimulationSources } from '@/utils/directionalSources';
import { useMuteSoloGroups } from '@/hooks/useMuteSoloGroups';
import { PYROOMACOUSTICS_SIMULATION_MODE_FOA } from '@/utils/constants';

export function useDirectionalSources() {
  const soundscapeData = useSoundscapeStore((s) => s.soundscapeData);
  const soundConfigs = useSoundscapeStore((s) => s.soundConfigs);
  const activeSoundParentIndex = useUIStore((s) => s.activeSoundParentIndex);
  const selectedVariants = useAudioControlsStore((s) => s.selectedVariants);
  const mutedSounds = useAudioControlsStore((s) => s.mutedSounds);
  const soloedSounds = useAudioControlsStore((s) => s.soloedSounds);
  const muteSoloGroups = useMuteSoloGroups();
  const receivers = useReceiversStore((s) => s.receivers);
  const gridListeners = useGridListenersStore((s) => s.gridListeners);

  const directionalCount = useMemo(
    () => countDirectionalSimulationSources({
      sounds: soundscapeData ?? [],
      cards: soundConfigs ?? [],
      activeSoundParentIndex,
      mutedSounds,
      soloedSounds,
      muteSoloGroups,
      selectedVariants,
    }),
    [soundscapeData, soundConfigs, activeSoundParentIndex, mutedSounds, soloedSounds, muteSoloGroups, selectedVariants],
  );

  const listenerCount = useMemo(
    () =>
      receivers.filter((r) => !r.hiddenForSimulation).length +
      gridListeners.filter((g) => !g.hiddenForSimulation).reduce((n, g) => n + g.points.length, 0),
    [receivers, gridListeners],
  );

  const runs = useCallback(
    (simulationMode: string) => listenerCount * (simulationMode === PYROOMACOUSTICS_SIMULATION_MODE_FOA ? 4 : 1),
    [listenerCount],
  );

  return { directionalCount, listenerCount, runs };
}
