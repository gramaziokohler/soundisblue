/**
 * GridHeatmapResults — the heatmap of a ray-tracing run's grid listeners, on its result card.
 *
 * The run mapped every grid point (backend services/grid_heatmap_service.py). Two states:
 *
 * 1. no grid point selected or activated: the parameter, band and source choice, the colour legend
 *    with editable bounds, and a toggle that shows or hides the map in the 3D view;
 * 2. a point selected (clicked) or activated (first-person): the same; the card lists the point's IR
 *    previews below (SimulationResultContent), `irState` says whether they are rendering.
 *
 * On top, the run's metrics averaged over its grid points (`gridAverageMetrics`): the on-demand IRs are not
 * analysed.
 *
 * SPL (dB(A)) and STI follow the sound cards' levels, mute, solo, categories and timeline live (`scene`,
 * lib/acoustics/speech-metrics.ts); the STI needs the grid's speech transfer, which older runs lack.
 */

'use client';

import { useEffect, useMemo, useState } from 'react';
import { sourcePositionLabel } from '@/utils/positionKey';
import { CardSelect } from '@/components/ui/CardSelect';
import { ColorScale } from '@/components/ui/ColorScale';
import { Notice } from '@/components/ui/Notice';
import { Spinner } from '@/components/ui/Spinner';
import { ToggleField } from '@/components/ui/ToggleField';
import { AcousticMetricsTable } from './AcousticMetricsTable';
import { useGridListenersStore } from '@/store';
import { useUIStore } from '@/store/uiStore';
import { GRID_HEATMAP } from '@/utils/constants';
import { gridPointOf } from '@/utils/gridListenerPoints';
import {
  gridAverageMetrics,
  gridHeatmapValues,
  gridParameterMeta,
  valueRange,
  type GridHeatmapBand,
} from '@/lib/acoustics/grid-heatmap';
import type { ListenerScene } from '@/lib/acoustics/speech-metrics';
import type { GridHeatmapParameter, GridHeatmapWithSpeech, GridPointIRState } from '@/types/gridHeatmap';

type Box = { min: [number, number, number]; max: [number, number, number] };

interface GridHeatmapResultsProps {
  docs: GridHeatmapWithSpeech[] | undefined;
  /**
   * Owner of the drawn map (uiStore.activeGradientMap.ownerId): only this card clears it. Every result card's
   * listener gradient clears the owner-less map whenever the grid listeners change.
   */
  ownerId: string;
  /** Draw the map only while the card is expanded. */
  isExpanded: boolean;
  /** The active scene at the run's simulated sources (useListenerScene): the live SPL and STI. */
  scene: ListenerScene | null;
  /** The selected or activated grid point (`${gridId}-${index}`), or null. */
  selectedPointId: string | null;
  irState: GridPointIRState;
  irError: string | null;
}

const MUTED = { color: 'var(--color-on-blue-muted)' } as const;
const TITLE = { color: 'var(--color-on-blue)' } as const;

function bandLabel(f: number): string {
  return f >= 1000 ? `${f / 1000} kHz` : `${f} Hz`;
}

export function GridHeatmapResults({
  docs,
  ownerId,
  isExpanded,
  scene,
  selectedPointId,
  irState,
  irError,
}: GridHeatmapResultsProps) {
  const [parameter, setParameter] = useState<GridHeatmapParameter>(GRID_HEATMAP.DEFAULT_PARAMETER);
  const [band, setBand] = useState<GridHeatmapBand>(GRID_HEATMAP.BROADBAND);
  const [source, setSource] = useState<string>(GRID_HEATMAP.ALL_SOURCES);
  const [shown, setShown] = useState(true);
  const [bounds, setBounds] = useState<{ min: number; max: number } | null>(null);
  const gridListeners = useGridListenersStore((s) => s.gridListeners);
  const setActiveGradientMap = useUIStore((s) => s.setActiveGradientMap);
  const heatmapColorScale = useUIStore((s) => s.heatmapColorScale);
  const clearGradientMap = useUIStore((s) => s.clearGradientMap);

  const first = docs?.[0];
  // the STI needs every grid's speech transfer (a run from before it existed has none)
  const hasSpeech = !!docs && docs.length > 0 && docs.every((d) => d.speech !== null);
  const shownParameter: GridHeatmapParameter = parameter === 'sti' && !hasSpeech ? GRID_HEATMAP.DEFAULT_PARAMETER : parameter;
  // the STI is one number per point: no band choice
  const shownBand: GridHeatmapBand = shownParameter === 'sti' ? GRID_HEATMAP.BROADBAND : band;
  const values = useMemo(
    () => (docs ?? []).map((doc) => gridHeatmapValues(doc, shownParameter, shownBand, source, scene)),
    [docs, shownParameter, shownBand, source, scene],
  );
  const range = useMemo(() => valueRange(values.flat()), [values]);

  // the bounds follow the data until edited; a new parameter, band or source resets them
  useEffect(() => { setBounds(null); }, [shownParameter, shownBand, source]);
  const shownBounds = bounds ?? range;

  useEffect(() => {
    if (!isExpanded || !shown || !docs || !shownBounds) { clearGradientMap(ownerId); return; }
    const pointValues: Array<{ position: [number, number, number]; value: number }> = [];
    let box: Box | null = null;
    docs.forEach((doc, d) => {
      const grid = gridListeners.find((g) => g.id === doc.grid_id);
      if (grid?.boundingBox && !box) box = grid.boundingBox;
      doc.points.forEach((position, p) => {
        const value = values[d]?.[p];
        if (value !== null && value !== undefined) pointValues.push({ position, value });
      });
    });
    if (!box || pointValues.length === 0) { clearGradientMap(ownerId); return; }
    setActiveGradientMap({ metric: shownParameter, ownerId, pointValues, boundingBox: box, range: shownBounds });
  }, [isExpanded, shown, docs, values, shownBounds, shownParameter, gridListeners, ownerId, setActiveGradientMap, clearGradientMap]);
  useEffect(() => () => clearGradientMap(ownerId), [clearGradientMap, ownerId]);

  // the selected point's row in its grid's document
  const selected = useMemo(() => {
    const point = selectedPointId ? gridPointOf(selectedPointId) : null;
    const doc = point ? docs?.find((d) => d.grid_id === point.gridId) : undefined;
    const row = point && doc ? doc.point_index.indexOf(point.index) : -1;
    return doc && row >= 0 ? { doc, row } : null;
  }, [selectedPointId, docs]);
  // the run's metrics averaged over the grid points (the on-demand IRs are not analysed)
  const average = useMemo(() => (docs ? gridAverageMetrics(docs) : null), [docs]);

  if (docs === undefined) {
    return <div className="flex items-center gap-2 py-1.5 text-[11px]" style={MUTED}><Spinner size={12} />Loading heatmap…</div>;
  }
  if (!first) return <Notice type="warning" message="The grid listeners' heatmap is no longer available (the run expired)." />;

  const meta = gridParameterMeta(shownParameter);
  const levelParameter = shownParameter === 'spl';
  const liveParameter = levelParameter || shownParameter === 'sti';
  const silentScene = liveParameter && range === null;
  return (
    <div className="card-stack--md">
      {average && <AcousticMetricsTable params={average.params} bands={average.bands} />}
      <h3 className="text-xs font-semibold" style={TITLE}>Grid heatmap</h3>
      <div className="flex items-center gap-2">
        <span className="text-[10px] shrink-0" style={MUTED}>Parameter</span>
        <CardSelect
          value={shownParameter}
          onChange={(v) => setParameter(v as GridHeatmapParameter)}
          compact
          className="flex-1"
          options={GRID_HEATMAP.PARAMETERS.map((p) => ({
            value: p.key,
            label: p.unit ? `${p.label} (${p.unit})` : p.label,
            ...(p.key === 'sti' && !hasSpeech
              ? { disabled: true, title: 'Re-run the simulation to map the STI (this run has no speech transfer)' }
              : {}),
          }))}
        />
      </div>
      {shownParameter !== 'sti' && (
        <div className="flex items-center gap-2">
          <span className="text-[10px] shrink-0" style={MUTED}>Band</span>
          <CardSelect
            value={String(band)}
            onChange={(v) => setBand(v === GRID_HEATMAP.BROADBAND ? GRID_HEATMAP.BROADBAND : Number(v))}
            compact
            className="flex-1"
            options={[
              { value: GRID_HEATMAP.BROADBAND, label: GRID_HEATMAP.SINGLE_NUMBER_LABELS[levelParameter ? 'level' : 'other'] },
              ...first.bands.map((f, i) => ({ value: String(i), label: bandLabel(f) })),
            ]}
          />
        </div>
      )}
      {first.sources.length > 1 && (
        <div className="flex items-center gap-2">
          <span className="text-[10px] shrink-0" style={MUTED}>Source</span>
          <CardSelect
            value={source}
            onChange={setSource}
            compact
            className="flex-1"
            options={[
              { value: GRID_HEATMAP.ALL_SOURCES, label: 'All sources' },
              ...first.sources.map((s) => ({ value: s.id, label: sourcePositionLabel(s.id) })),
            ]}
          />
        </div>
      )}
      <ToggleField checked={shown} onChange={setShown} label="Show heatmap" onBlueBackground />
      {shownBounds && (
        <ColorScale
          label={meta.label}
          unit={meta.unit}
          decimals={meta.digits}
          band={shownParameter === 'sti' ? undefined : shownBand === GRID_HEATMAP.BROADBAND
            ? GRID_HEATMAP.SINGLE_NUMBER_LABELS[levelParameter ? 'level' : 'other']
            : bandLabel(first.bands[shownBand])}
          scale={heatmapColorScale}
          onBlueBackground
          min={shownBounds.min}
          max={shownBounds.max}
          onMinChange={(v) => setBounds({ min: v, max: shownBounds.max })}
          onMaxChange={(v) => setBounds({ min: shownBounds.min, max: v })}
        />
      )}
      {!liveParameter && source === GRID_HEATMAP.ALL_SOURCES && first.sources.length > 1 && (
        <p className="text-[10px]" style={MUTED}>All sources at equal level; SPL and STI follow the sound cards.</p>
      )}
      {silentScene && (
        <p className="text-[10px]" style={MUTED}>
          {shownParameter === 'sti'
            ? 'No talker (speech sound) of the scene plays at a simulated source.'
            : 'No audible sound of the scene plays at a simulated source.'}
        </p>
      )}

      {selected && selectedPointId && (
        <div className="card-stack--tight">
          {!selected.doc.inside[selected.row] && (
            <Notice type="warning" message="This point is outside the room: it has no response." />
          )}
          {irState === 'rendering' && (
            <div className="flex items-center gap-2 text-[11px]" style={MUTED}><Spinner size={12} />Rendering IRs…</div>
          )}
          {irState === 'error' && irError && <Notice type="error" message={irError} />}
        </div>
      )}
    </div>
  );
}
