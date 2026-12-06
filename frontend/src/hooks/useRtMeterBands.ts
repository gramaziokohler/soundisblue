'use client';

/** Hook choosing what the bottom-bar reverberation meter shows: the activated card's simulated T30, else the estimate. */

import { useMemo } from 'react';
import { useAcousticsSimulationStore } from '@/store';
import { useRtEstimate } from '@/hooks/useRtEstimate';
import { useConfigBandMetrics } from '@/hooks/useConfigBandMetrics';
import { simulatedRtBands, type RtBand } from '@/lib/acoustics/rt-estimate';
import { CARD_TYPE_LABELS } from '@/types/card';
import { RT_METER } from '@/utils/constants';

export type RtMeterSource = 'simulated' | 'estimate';

export interface RtMeterBands {
  bands: RtBand[] | null;
  source: RtMeterSource;
  /** Name of the card the simulated bands come from; null for the estimate. */
  cardName: string | null;
}

/**
 * The meter's bands. With a completed card activated, its simulated T30 per band, averaged over the
 * listeners the way the card's metrics table does (`aggregateMappedBandMetrics` over the same run results,
 * one fetch shared with the card). While those load, or when the card has no T30 in a meter band, the
 * Eyring estimate of `useRtEstimate`.
 */
export function useRtMeterBands(): RtMeterBands {
  const estimate = useRtEstimate();
  const config = useAcousticsSimulationStore((s) =>
    s.activeSimulationIndex === null ? null : s.simulationConfigs[s.activeSimulationIndex] ?? null);
  const completed = config?.state === 'completed' ? config : null;
  const { metrics, loading } = useConfigBandMetrics(completed);

  const simulated = useMemo(() => {
    if (!completed || loading) return null;
    return simulatedRtBands(metrics, RT_METER.BANDS_HZ);
  }, [completed, loading, metrics]);

  if (completed && simulated) {
    return { bands: simulated, source: 'simulated', cardName: completed.display_name || CARD_TYPE_LABELS[completed.type] };
  }
  return { bands: estimate, source: 'estimate', cardName: null };
}
