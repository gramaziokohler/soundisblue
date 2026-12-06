'use client';

/** Hook giving the per-band metrics of a completed simulation card, averaged over its listeners as the card's metrics table does. */

import { useMemo } from 'react';
import { runResultsEngine, useRunGridHeatmaps, useRunResults } from '@/hooks/useRunResults';
import { aggregateMappedBandMetrics, type BandMetrics } from '@/lib/acoustics/band-metrics';
import { withoutGridPoints } from '@/lib/acoustics/rt-estimate';
import type { SimulationConfig } from '@/types/acoustics';

export interface ConfigBandMetrics {
  /** Null while loading, for a card that is not completed, and for one without band metrics. */
  metrics: BandMetrics | null;
  loading: boolean;
}

/**
 * The band metrics of a completed card: `aggregateMappedBandMetrics` over its run's results (one fetch
 * per run, shared with the card's own table through `useRunResults`) and its IR mapping.
 */
export function useConfigBandMetrics(config: SimulationConfig | null | undefined): ConfigBandMetrics {
  const completed = config?.state === 'completed' ? config : null;
  const simulationId = completed && 'currentSimulationId' in completed ? completed.currentSimulationId : undefined;
  const engine = completed ? runResultsEngine(completed.type) : undefined;
  const runResults = useRunResults(simulationId, engine);
  const gridEntries = useRunGridHeatmaps(simulationId, engine);
  const mapping = completed && 'sourceReceiverIRMapping' in completed ? completed.sourceReceiverIRMapping : undefined;
  // As in the metrics table: a ray-tracing grid run lists its single listeners, not the grid points.
  const gridRun = gridEntries.length > 0 && completed?.type === 'pyroomacoustics';
  const loading = !!simulationId && !!engine && runResults === undefined;

  const metrics = useMemo(() => {
    if (!completed || loading) return null;
    return aggregateMappedBandMetrics(gridRun ? withoutGridPoints(mapping) : mapping, runResults ?? undefined);
  }, [completed, loading, gridRun, mapping, runResults]);

  return { metrics, loading };
}
