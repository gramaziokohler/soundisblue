'use client';

/**
 * Hook that fetches and caches the grid listener heatmap documents of a simulation run, each with its
 * grid's speech transfer (each point's MTF per source; null for a run from before it existed).
 */

import { useEffect, useState } from 'react';
import { parseGridSpeech } from '@/lib/acoustics/grid-speech';
import { apiService } from '@/services/api';
import type { GridHeatmapEntry, GridHeatmapWithSpeech, GridSpeechTransfer } from '@/types/gridHeatmap';

// One fetch per grid of a run (a new run has a new simulation id, so an entry never goes stale)
const docCache = new Map<string, Promise<GridHeatmapWithSpeech | null>>();

/** The grid's speech transfer; null when the run has none or it cannot be read (the heatmap still shows). */
async function fetchSpeech(simulationId: string, gridId: string): Promise<GridSpeechTransfer | null> {
  try {
    const buffer = await apiService.getGridSpeech(simulationId, gridId);
    return buffer ? parseGridSpeech(buffer) : null;
  } catch {
    return null;
  }
}

function fetchDoc(simulationId: string, gridId: string): Promise<GridHeatmapWithSpeech | null> {
  const key = `${simulationId}:${gridId}`;
  const cached = docCache.get(key);
  if (cached) return cached;
  const request = Promise.all([apiService.getGridHeatmap(simulationId, gridId), fetchSpeech(simulationId, gridId)])
    .then(([doc, speech]) => ({ ...doc, speech }))
    .catch(() => {
      docCache.delete(key);
      return null;
    });
  docCache.set(key, request);
  return request;
}

/** The heatmaps of a run's grid listeners (`grid_heatmaps` of its results JSON); undefined while loading. */
export function useGridHeatmapDocs(
  simulationId: string | null | undefined,
  entries: readonly GridHeatmapEntry[],
): GridHeatmapWithSpeech[] | undefined {
  const [docs, setDocs] = useState<GridHeatmapWithSpeech[] | undefined>(undefined);
  const key = entries.map((e) => e.grid_id).join('|');
  useEffect(() => {
    if (!simulationId || entries.length === 0) { setDocs([]); return; }
    let cancelled = false;
    setDocs(undefined);
    void Promise.all(entries.map((e) => fetchDoc(simulationId, e.grid_id))).then((found) => {
      if (!cancelled) setDocs(found.filter((d): d is GridHeatmapWithSpeech => d !== null));
    });
    return () => { cancelled = true; };
    // the entries are read through their grid ids
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [simulationId, key]);
  return docs;
}
