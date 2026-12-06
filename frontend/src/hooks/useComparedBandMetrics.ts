'use client';

/** Hook giving the band metrics of the cards a simulation card's band chart is compared with. */

import { useAcousticsSimulationStore } from '@/store';
import { useConfigBandMetrics } from '@/hooks/useConfigBandMetrics';
import { comparisonCardName, isComparableConfig } from '@/lib/acoustics/band-comparison';
import type { BandMetrics } from '@/lib/acoustics/band-metrics';
import type { SimulationConfig } from '@/types/acoustics';
import { BAND_CHART } from '@/utils/constants';

export interface ComparedBandMetrics {
  /** Id of the compared card. */
  id: string;
  name: string;
  /** Null when the card has no band metrics. */
  metrics: BandMetrics | null;
}

const NO_IDS: string[] = [];

/**
 * The cards `configId` is compared with, in the order they were chosen, each with its band metrics (the
 * same hook as the card's own table, one results fetch per run). A card still loading, no longer
 * completed or removed is left out. Hooks cannot run in a loop over a variable list, so there is one
 * call per slot (`BAND_CHART.MAX_COMPARED`, a constant: the hook order never changes).
 */
export function useComparedBandMetrics(configId: string): ComparedBandMetrics[] {
  const ids = useAcousticsSimulationStore((s) => s.comparisonByConfig[configId] ?? NO_IDS);
  const configs = useAcousticsSimulationStore((s) => s.simulationConfigs);

  const slots: Array<SimulationConfig | undefined> = [];
  for (let slot = 0; slot < BAND_CHART.MAX_COMPARED; slot++) {
    const found = configs.find((c) => c.id === ids[slot]);
    slots.push(found && isComparableConfig(found) ? found : undefined);
  }

  const compared: ComparedBandMetrics[] = [];
  for (const config of slots) {
    // Always MAX_COMPARED calls per render, so the hook order is stable.
    const { metrics, loading } = useConfigBandMetrics(config);
    if (config && !loading) compared.push({ id: config.id, name: comparisonCardName(config), metrics });
  }
  return compared;
}
