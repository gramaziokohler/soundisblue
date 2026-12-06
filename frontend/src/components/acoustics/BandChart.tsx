'use client';

/** Grouped bar chart of one room-acoustic parameter across octave bands for one or several simulations, readable without pointing at it. */

import { useId, useRef } from 'react';
import { X } from 'lucide-react';
import { CardChipGroup } from '@/components/ui/CardChipGroup';
import { IconButton } from '@/components/ui/IconButton';
import { useElementSize } from '@/hooks/useElementSize';
import type { BandChartSeries } from '@/lib/acoustics/band-comparison';
import { formatBandFrequency, type BandMetricKey } from '@/lib/acoustics/band-metrics';
import { linearScale, niceTicks } from '@/lib/charts/scale';
import { groupedBars } from '@/lib/charts/svg-layout';
import { BAND_CHART, CHART } from '@/utils/constants';

/** One choice of the parameter chooser, with how its values read. */
interface BandChartParameter {
  key: BandMetricKey;
  label: string;
  unit: string;
  /** Decimals of a value in the accessible description. */
  digits: number;
  /** Hover text of the chooser chip. */
  title?: string;
}

export interface BandChartProps {
  /** The parameter shown. */
  parameter: BandMetricKey;
  onParameterChange: (key: BandMetricKey) => void;
  parameters: BandChartParameter[];
  /** Band centre frequencies (Hz). */
  bands: number[];
  /** One to `1 + BAND_CHART.MAX_COMPARED` series: the first is the simulation in focus, the others are compared with it. */
  series: BandChartSeries[];
  /** Gives the legend entry of a series that has an `id` a remove button. */
  onRemoveSeries?: (id: string) => void;
  /** Bands whose value is not trustworthy: drawn faded (the caller explains the fading). */
  weakBands?: boolean[];
  /** `blue` for a chart on a blue card (on-blue colours). */
  tone?: 'blue' | 'surface';
}

const unitSuffix = (unit: string) => (unit === '' || unit === '%' ? unit : ` ${unit}`);

/**
 * BandChart Component
 *
 * One parameter (T30, EDT, C50 ...) per octave band as grouped bars: series 1 is the simulation in
 * focus, the others the cards it is compared with (series 3 and 4 carry a stripe and a dot texture, so
 * colour is not the only cue). The chart reads statically: the y-axis carries the values and the unit
 * caption, the x-axis the bands. The exact values are in the metrics table, and the plot's accessible
 * name lists them.
 *
 * Usage:
 * ```tsx
 * <BandChart parameter="T30" onParameterChange={setKey} parameters={params} bands={[125, 250]}
 *   series={[{ name: 'Result', values: [1.2, 1.1] }]} tone="blue" />
 * ```
 */
export function BandChart({
  parameter,
  onParameterChange,
  parameters,
  bands,
  series,
  onRemoveSeries,
  weakBands,
  tone = 'surface',
}: BandChartProps) {
  const textureId = useId().replace(/:/g, '');
  const plotRef = useRef<HTMLDivElement>(null);
  const { width } = useElementSize(plotRef);

  const meta = parameters.find((p) => p.key === parameter) ?? parameters[0];
  const { label, unit, digits } = meta;
  const suffix = unitSuffix(unit);

  const finite = series.flatMap((s) => s.values).filter((v): v is number => v !== null && Number.isFinite(v));
  const axis = niceTicks(Math.min(0, ...finite), Math.max(0, ...finite));
  const height = CHART.BAND_PLOT_HEIGHT;
  const top = CHART.PAD.TOP;
  const bottom = height - CHART.PAD.BOTTOM;
  const left = CHART.PAD.LEFT;
  const right = width - CHART.PAD.RIGHT;
  const yOf = linearScale([axis.lo, axis.hi], [bottom, top]);
  const cell = (right - left) / Math.max(1, bands.length);

  const bars = width > 0 ? groupedBars({ values: series.map((s) => s.values), x0: left, x1: right, yOf, baseline: yOf(0) }) : [];

  const valuesText = series
    .map((s) => `${s.name}: ${bands.map((hz, band) => {
      const v = s.values[band] ?? null;
      return `${formatBandFrequency(hz)} Hz ${v === null ? '–' : `${v.toFixed(digits)}${suffix}`}`;
    }).join(', ')}`)
    .join('. ');

  return (
    <div className="chart-box card-stack" data-tone={tone}>
      <CardChipGroup
        options={parameters.map((p) => p.label)}
        selected={[label]}
        mode="single"
        ariaLabel="Parameter"
        titles={Object.fromEntries(parameters.filter((p) => p.title).map((p) => [p.label, p.title as string]))}
        onBlueBackground={tone === 'blue'}
        onChange={([next]) => {
          const picked = parameters.find((p) => p.label === next);
          if (picked) onParameterChange(picked.key);
        }}
      />
      {series.length > 1 && (
        <div className="chart-legend chart-legend--row">
          {series.map((s, i) => (
            <span key={(s.id ?? s.name) + i}>
              <i className={`chart-swatch chart-swatch--${i + 1}`} />{s.name}
              {s.id !== undefined && onRemoveSeries && (
                <IconButton
                  icon={<X />}
                  label={`${BAND_CHART.REMOVE_LABEL} ${s.name}`}
                  onBlue={tone === 'blue'}
                  onClick={() => onRemoveSeries(s.id as string)}
                />
              )}
            </span>
          ))}
        </div>
      )}
      <div ref={plotRef} style={{ height }}>
        {width > 0 && (
          <svg
            className="chart-svg"
            width={width}
            height={height}
            role="img"
            aria-label={`${label}${unit ? ` in ${unit}` : ''} per octave band. ${valuesText}`}
          >
            <text className="chart-tick" x={0} y={CHART.PAD.TOP - 4}>{label}{unit ? ` [${unit}]` : ''}</text>
            {axis.ticks.map((tick) => (
              <g key={tick}>
                <line className="chart-grid" x1={left} x2={right} y1={yOf(tick)} y2={yOf(tick)} />
                <text className="chart-tick" x={left - 6} y={yOf(tick) + 3} textAnchor="end">{tick.toFixed(axis.decimals)}</text>
              </g>
            ))}
            <line className="chart-axis" x1={left} x2={left} y1={top} y2={bottom} />
            <line className="chart-axis" x1={left} x2={right} y1={yOf(0)} y2={yOf(0)} />
            <defs>
              <pattern id={`${textureId}-stripes`} width={BAND_CHART.TEXTURE_TILE} height={BAND_CHART.TEXTURE_TILE} patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                <rect className="chart-texture" width={BAND_CHART.TEXTURE_TILE / 2} height={BAND_CHART.TEXTURE_TILE} />
              </pattern>
              <pattern id={`${textureId}-dots`} width={BAND_CHART.TEXTURE_TILE} height={BAND_CHART.TEXTURE_TILE} patternUnits="userSpaceOnUse">
                <circle className="chart-texture" cx={BAND_CHART.TEXTURE_TILE / 2} cy={BAND_CHART.TEXTURE_TILE / 2} r={BAND_CHART.TEXTURE_TILE / 4} />
              </pattern>
            </defs>
            {bars.map((bar) => {
              // Series 3 and 4 get a texture on top of their colour (series 1 and 2 stay solid).
              const texture = bar.series === 2 ? 'stripes' : bar.series === 3 ? 'dots' : null;
              return (
                <g key={`${bar.band}-${bar.series}`} className={weakBands?.[bar.band] ? 'chart-bar--weak' : undefined}>
                  <rect className={`chart-bar--${bar.series + 1}`} x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx={1} />
                  {texture && (
                    <rect x={bar.x} y={bar.y} width={bar.width} height={bar.height} rx={1} fill={`url(#${textureId}-${texture})`} />
                  )}
                </g>
              );
            })}
            <text className="chart-tick" x={left - 6} y={height - 5} textAnchor="end">Hz</text>
            {bands.map((hz, band) => (
              <text
                key={hz}
                className="chart-tick"
                x={left + cell * (band + 0.5)}
                y={height - 5}
                textAnchor="middle"
              >
                {formatBandFrequency(hz)}
              </text>
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}
