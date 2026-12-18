'use client';

/**
 * useGridRunState — the result card's state for a ray-tracing run that mapped its grid listeners.
 *
 * The selected grid point is the one last clicked in 3D (`uiStore.listenerFocus`) or activated in
 * first-person mode (`forcedActiveGroupId`), when it belongs to one of the run's grids; leaving
 * first-person mode on it goes back to the heatmap alone. It owns the point's on-demand IRs (useGridPointIR), the
 * run's heatmap documents with each grid's speech transfer (speech.bin, useGridHeatmapDocs: the live STI map),
 * and the pairs the card lists: the selected point's, or with none selected the run's other listeners' (never
 * every grid point). The live SPL and STI come from the card's listener scene (useListenerScene).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useUIStore } from '@/store/uiStore';
import { useGridHeatmapDocs } from '@/hooks/useGridHeatmapDocs';
import { useGridPointIR, type GridPointIR } from '@/hooks/useGridPointIR';
import { gridPointOf } from '@/utils/gridListenerPoints';
import type { SourceReceiverIRMapping } from '@/types/audio';
import type { GridHeatmapEntry, GridHeatmapWithSpeech } from '@/types/gridHeatmap';

interface GridRunArgs {
  gridRun: boolean;
  gridEntries: GridHeatmapEntry[];
  configId: string;
  simulationId: string | undefined;
  canEdit: boolean;
  forcedActiveGroupId?: string | null;
  sourceReceiverIRMapping: SourceReceiverIRMapping | undefined;
  pairDefinitions?: Array<{ sourceId: string; receiverId: string }>;
  sourceDisplayNames?: Record<string, string>;
  receiverDisplayNames?: Record<string, string>;
}

export interface GridRunState {
  selectedPointId: string | null;
  setSelectedPointId: (id: string | null) => void;
  pointIR: GridPointIR;
  gridDocs: GridHeatmapWithSpeech[] | undefined;
  listedMapping: SourceReceiverIRMapping | undefined;
  listedPairs: Array<{ sourceId: string; receiverId: string }> | undefined;
  /** The library ids of the listed IRs, so the IR list shows no other imported IR (not "unmapped" either). */
  listedIRIds: string[];
}

export function useGridRunState({
  gridRun,
  gridEntries,
  configId,
  simulationId,
  canEdit,
  forcedActiveGroupId,
  sourceReceiverIRMapping,
  pairDefinitions,
  sourceDisplayNames,
  receiverDisplayNames,
}: GridRunArgs): GridRunState {
  const [selectedPointId, setSelectedPointId] = useState<string | null>(null);
  const listenerFocus = useUIStore((s) => s.listenerFocus);
  // the page keeps the current IRs while an activated point of these grids renders (useGridRunPointPending)
  const gridIdsKey = gridRun ? gridEntries.map((g) => g.grid_id).join('|') : '';
  useEffect(() => {
    useUIStore.getState().setOnDemandGrids(configId, gridIdsKey ? gridIdsKey.split('|') : []);
    return () => useUIStore.getState().setOnDemandGrids(configId, []);
  }, [configId, gridIdsKey]);
  const isRunPoint = useCallback(
    (id: string | null | undefined) => {
      const point = id ? gridPointOf(id) : null;
      return !!point && gridEntries.some((g) => g.grid_id === point.gridId);
    },
    [gridEntries],
  );
  useEffect(() => {
    if (gridRun && isRunPoint(listenerFocus?.id)) setSelectedPointId(listenerFocus?.id ?? null);
  }, [gridRun, isRunPoint, listenerFocus?.id, listenerFocus?.version]);
  // activating a point selects it; leaving first-person mode on it goes back to the heatmap alone
  const activatedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!gridRun) return;
    if (isRunPoint(forcedActiveGroupId)) {
      activatedRef.current = forcedActiveGroupId ?? null;
      setSelectedPointId(forcedActiveGroupId ?? null);
    } else if (activatedRef.current) {
      const left = activatedRef.current;
      activatedRef.current = null;
      setSelectedPointId((current) => (current === left ? null : current));
    }
  }, [gridRun, isRunPoint, forcedActiveGroupId]);

  const selectedGrid = selectedPointId ? gridEntries.find((g) => g.grid_id === gridPointOf(selectedPointId)?.gridId) : undefined;
  const pointIR = useGridPointIR(
    configId, simulationId, gridRun ? selectedPointId : null, selectedGrid?.source_ids ?? [], canEdit,
    { sources: sourceDisplayNames, receivers: receiverDisplayNames },
  );
  const gridDocs = useGridHeatmapDocs(gridRun ? simulationId : null, gridEntries);

  const listed = useCallback(
    (receiverId: string) => (selectedPointId ? receiverId === selectedPointId : !gridPointOf(receiverId)),
    [selectedPointId],
  );
  const listedMapping = useMemo<SourceReceiverIRMapping | undefined>(() => {
    if (!gridRun || !sourceReceiverIRMapping) return sourceReceiverIRMapping;
    const out: SourceReceiverIRMapping = {};
    for (const [sourceId, receivers] of Object.entries(sourceReceiverIRMapping)) {
      const kept = Object.fromEntries(Object.entries(receivers).filter(([receiverId]) => listed(receiverId)));
      if (Object.keys(kept).length) out[sourceId] = kept;
    }
    return out;
  }, [gridRun, sourceReceiverIRMapping, listed]);
  const listedPairs = useMemo(
    () => (gridRun ? pairDefinitions?.filter((p) => listed(p.receiverId)) : pairDefinitions),
    [gridRun, pairDefinitions, listed],
  );

  const listedIRIds = useMemo(() => {
    const ids = new Set<string>();
    for (const receivers of Object.values(listedMapping ?? {})) for (const ir of Object.values(receivers)) if (ir?.id) ids.add(ir.id);
    return Array.from(ids);
  }, [listedMapping]);

  return { selectedPointId, setSelectedPointId, pointIR, gridDocs, listedMapping, listedPairs, listedIRIds };
}
