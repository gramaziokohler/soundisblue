'use client';

/**
 * "Set level for a room target…" on a positioned background sound card (an HVAC grille, a machine): when
 * the active simulation holds the sound's source, it sets the level at 1 m that gives the chosen mean
 * dB(A) over the run's listeners from this source alone (lib/acoustics/speech-metrics.ts
 * `levelForRoomTarget`, with the run's band gains and the sound's measured spectrum). Editing only
 * (`useCanEdit`); hidden when no listener of the active run has band gains for the source.
 */

import { useMemo, useState } from 'react';
import { NumberField } from '@/components/ui/NumberField';
import { useCanEdit } from '@/hooks/useCanEdit';
import { runResultsEngine, useRunResults } from '@/hooks/useRunResults';
import { soundsAtSources } from '@/lib/acoustics/grid-heatmap';
import { levelForRoomTarget } from '@/lib/acoustics/speech-metrics';
import { clampLevelDbA } from '@/lib/audio/utils/calibrated-level';
import { useAcousticsSimulationStore } from '@/store';
import { ROOM_TARGET_LEVEL } from '@/utils/constants';
import { gridPointOf } from '@/utils/gridListenerPoints';
import type { SoundLevelProfile } from '@/types/audio';

interface RoomTargetLevelProps {
  soundId: string;
  position: [number, number, number];
  levelProfile: SoundLevelProfile | undefined;
  /** Sets the card's level (dB(A) at 1 m). */
  onApply: (levelDbA: number) => void;
}

export function RoomTargetLevel({ soundId, position, levelProfile, onApply }: RoomTargetLevelProps) {
  const canEdit = useCanEdit();
  const [open, setOpen] = useState(false);
  const [target, setTarget] = useState<number>(ROOM_TARGET_LEVEL.DEFAULT_DBA);
  const simulation = useAcousticsSimulationStore((s) => (
    s.activeSimulationIndex !== null ? s.simulationConfigs[s.activeSimulationIndex] ?? null : null
  ));
  const positions = simulation && 'simulationPositions' in simulation ? simulation.simulationPositions : undefined;
  const simulationId = simulation && 'currentSimulationId' in simulation ? simulation.currentSimulationId : undefined;
  const results = useRunResults(simulationId, simulation ? runResultsEngine(simulation.type) : undefined);

  // the band gains from this sound's simulated source to each listener of the run (grid points left out)
  const gains = useMemo(() => {
    if (!positions || !results) return [];
    const [sourceId] = Object.keys(soundsAtSources(positions.sources, [{ id: soundId, position }], positions.soundToPosKey));
    if (!sourceId) return [];
    return results
      .filter((r) => r.source_id === sourceId && r.receiver_id && !gridPointOf(r.receiver_id))
      .map((r) => r.speech_transfer?.gain_db)
      .filter((g): g is Array<number | null> => Array.isArray(g));
  }, [positions, results, soundId, position]);

  if (!canEdit || gains.length === 0) return null;
  const level = levelForRoomTarget(target, gains, levelProfile?.octave_db);
  const muted = { color: 'var(--color-on-blue-muted)' };
  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="cursor-pointer self-start text-xxs underline-offset-2 hover:underline"
        style={muted}
      >
        Set level for a room target…
      </button>
    );
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xxs" style={muted}>
      <span>Mean at the listeners</span>
      <NumberField
        value={target}
        precision={0}
        step={1}
        min={ROOM_TARGET_LEVEL.MIN_DBA}
        max={ROOM_TARGET_LEVEL.MAX_DBA}
        onChange={(v) => setTarget(Math.min(ROOM_TARGET_LEVEL.MAX_DBA, Math.max(ROOM_TARGET_LEVEL.MIN_DBA, v)))}
        onBlueBackground
        aria-label="Target level at the listeners, dB(A)"
      />
      <span>dB(A) ({ROOM_TARGET_LEVEL.HINT})</span>
      <button
        type="button"
        disabled={level === null}
        onClick={() => {
          if (level === null) return;
          onApply(clampLevelDbA(level, 'background'));
          setOpen(false);
        }}
        className="cursor-pointer underline-offset-2 hover:underline disabled:cursor-not-allowed"
        style={{ color: 'var(--color-on-blue)' }}
      >
        Apply
      </button>
      <button type="button" onClick={() => setOpen(false)} className="cursor-pointer underline-offset-2 hover:underline">
        Cancel
      </button>
    </div>
  );
}
