'use client';

/** Grouped bar chart of one room-acoustic parameter across octave bands for one or two simulations, with a hover and keyboard readout. */

import { useRef, useState, type KeyboardEvent } from 'react';
import { CardChipGroup } from '@/components/ui/CardChipGroup';
import { useElementSize } from '@/hooks/useElementSize';
import { formatBandFrequency, type BandMetricKey } from '@/lib/acoustics/band-metrics';
import { linearScale, niceTicks } from '@/lib/charts/scale';
import { groupedBars } from '@/lib/charts/svg-layout';
import { CHART } from '@/utils/constants';

/** One choice of the parameter chooser, with how its values read. */
interface BandChartParameter {
  key: BandMetricKey;
  label: string;
  unit: string;
  /** Decimals of a value in the readout. */
  digits: number;
  /** Hover text of the chooser chip. */
  title?: string;
}

interface BandChartSeries {
  name: string;
  /** One value per band; null where the band was not measured. */
  values: Array<number | null>;
}

export interface BandChartProps {
  /** The parameter shown. */
  parameter: BandMetricKey;
  onParameterChange: (key: BandMetricKey) => void;
  parameters: BandChartParameter[];
  /** Band centre frequencies (Hz). */
  bands: number[];
  /** One or two series: the first is the simulation in focus, the second the reference. */
  series: BandChartSeries[];
  /** Bands whose value is not trustworthy: drawn faded, with `weakNote` in the readout. */
  weakBands?: boolean[];
  weakNote?: string;
  /** `blue` for a chart on a blue card (on-blue colours). */
  tone?: 'blue' | 'surface';
}

const formatValue = (value: number, digits: number) => value.toFixed(digits);
const unitSuffix = (unit: string) => (unit === '' || unit === '%' ? unit : ` ${unit}`);

/**
 * BandChart Component
 *
 * One parameter (T30, EDT, C50 ...) per octave band as grouped bars: series 1 is the simulation in
 * focus, series 2 the reference. The readout above the plot gives the hovered or focused band's values
 * (and, with two series, their difference); Left / Right / Home / End move between bands. The exact
 * values stay in the metrics table.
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
  weakBands,
  weakNote,
  tone = 'surface',
}: BandChartProps) {
  const plotRef = useRef<HTMLDivElement>(null);
  const hitRefs = useRef<Array<SVGRectElement | null>>([]);
  const { width } = useElementSize(plotRef);
  const [hover, setHover] = useState<number | null>(null);
  const [focused, setFocused] = useState<number | null>(null);
  const [roving, setRoving] = useState(0);

  const meta = parameters.find((p) => p.key === parameter) ?? parameters[0];
  const { label, unit, digits } = meta;
  const suffix = unitSuffix(unit);
  const shown = hover ?? focused;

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

  const bandText = (band: number) => {
    const values = series.map((s) => s.values[band] ?? null);
    const parts = values.map((v) => (v === null ? '–' : `${formatValue(v, digits)}${suffix}`));
    const [a, b] = values;
    const diff = a !== null && b !== null && b !== undefined ? b - a : null;
    return { parts, diff };
  };

  const readout = shown === null ? null : bandText(shown);

  const onKeyDown = (band: number) => (e: KeyboardEvent<SVGRectElement>) => {
    const target = e.key === 'ArrowRight' ? band + 1 : e.key === 'ArrowLeft' ? band - 1 : e.key === 'Home' ? 0 : e.key === 'End' ? bands.length - 1 : null;
    if (target === null) return;
    e.preventDefault();
    hitRefs.current[Math.min(bands.length - 1, Math.max(0, target))]?.focus();
  };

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
      <div className="chart-head" style={{ minHeight: CHART.READOUT_HEIGHT }}>
        <div className="chart-readout chart-readout--wrap">
          {shown === null || readout === null ? (
            <span>{label}{unit ? ` [${unit}]` : ''} per band · point at a band to read it</span>
          ) : (
            <>
              <span>{formatBandFrequency(bands[shown])} Hz</span>
              {readout.parts.map((text, i) => <b key={series[i].name + i}>{text}</b>)}
              {readout.diff !== null && <span>Δ {readout.diff > 0 ? '+' : ''}{formatValue(readout.diff, digits)}{suffix}</span>}
              {weakBands?.[shown] && weakNote && <span>{weakNote}</span>}
            </>
          )}
        </div>
        {series.length > 1 && (
          <div className="chart-legend">
            {series.map((s, i) => (
              <span key={s.name + i}><i className={`chart-swatch chart-swatch--${i + 1}`} />{s.name}</span>
            ))}
          </div>
        )}
      </div>
      <div ref={plotRef} style={{ height }}>
        {width > 0 && (
          <svg
            className="chart-svg"
            width={width}
            height={height}
            role="group"
            aria-label={`${label}${unit ? ` in ${unit}` : ''} per octave band${series.length > 1 ? `: ${series.map((s) => s.name).join(' and ')}` : ''}`}
            onPointerLeave={() => setHover(null)}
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
            {bars.map((bar) => (
              <rect
                key={`${bar.band}-${bar.series}`}
                className={`chart-bar--${bar.series + 1}${shown !== null && shown !== bar.band ? ' chart-bar--dim' : ''}${weakBands?.[bar.band] ? ' chart-bar--weak' : ''}`}
                x={bar.x}
                y={bar.y}
                width={bar.width}
                height={bar.height}
                rx={1}
              />
            ))}
            <text className="chart-tick" x={left - 6} y={height - 5} textAnchor="end">Hz</text>
            {bands.map((hz, band) => (
              <text
                key={hz}
                className={`chart-tick${shown === band ? ' chart-tick--active' : ''}`}
                x={left + cell * (band + 0.5)}
                y={height - 5}
                textAnchor="middle"
              >
                {formatBandFrequency(hz)}
              </text>
            ))}
            {bands.map((hz, band) => (
              <rect
                key={hz}
                ref={(el) => { hitRefs.current[band] = el; }}
                className="chart-hit"
                x={left + cell * band}
                y={top}
                width={cell}
                height={height - top}
                tabIndex={band === roving ? 0 : -1}
                role="img"
                aria-label={`${formatBandFrequency(hz)} Hz: ${bandText(band).parts.join(', ')}${weakBands?.[band] && weakNote ? `. ${weakNote}` : ''}`}
                onPointerEnter={() => setHover(band)}
                onPointerDown={() => setHover(band)}
                onFocus={() => { setFocused(band); setRoving(band); }}
                onBlur={() => setFocused(null)}
                onKeyDown={onKeyDown(band)}
              />
            ))}
          </svg>
        )}
      </div>
    </div>
  );
}
