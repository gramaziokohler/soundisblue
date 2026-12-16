/** Hook returning the ambisonic order the timeline mix exports at, refreshed on graph changes. */

import { useEffect, useState } from 'react';
import type { AudioOrchestrator } from '@/lib/audio/AudioOrchestrator';
import { AMBISONIC } from '@/utils/constants';
import { mixExportOrder, type MixExportOrder } from '@/lib/audio/utils/mix-export-order';

function readOrder(audioOrchestrator: AudioOrchestrator): MixExportOrder {
  return mixExportOrder(audioOrchestrator.getCurrentMode(), audioOrchestrator.getIRState().channelCount ?? 0);
}

/**
 * Order of the "Ambisonics" timeline export: the active simulation's IR order
 * in IR mode, 3rd order in Anechoic / Resonance (0 = mono IR).
 *
 * Kept in state and refreshed on audio-graph rebuilds and on the IR-related
 * props, instead of being read from the orchestrator during render: the scene
 * no longer re-renders every frame, so a render-time read could go stale.
 */
export function useMixExportOrder(
  audioOrchestrator: AudioOrchestrator | null | undefined,
  ...refreshKeys: unknown[]
): MixExportOrder {
  const [order, setOrder] = useState<MixExportOrder>(
    () => (audioOrchestrator ? readOrder(audioOrchestrator) : AMBISONIC.ORDER.TOA),
  );

  useEffect(() => {
    if (!audioOrchestrator) {
      setOrder(AMBISONIC.ORDER.TOA);
      return;
    }
    const read = () => setOrder(readOrder(audioOrchestrator));
    read();
    return audioOrchestrator.onGraphChanged(read);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audioOrchestrator, ...refreshKeys]);

  return order;
}
