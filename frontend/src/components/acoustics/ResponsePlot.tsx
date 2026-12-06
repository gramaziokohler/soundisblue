'use client';

/** SVG plot of the energy decay of an impulse response for one or two simulations, with a crosshair readout driven by pointer or arrow keys. */

import { useId, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { useElementSize } from '@/hooks/useElementSize';
import { energyDecayCurve, timeAxisUnit } from '@/lib/charts/response';
import { linearScale, nearestIndex, niceTicks } from '@/lib/charts/scale';
import { linePath } from '@/lib/charts/svg-layout';
import { CHART } from '@/utils/constants';

export interface ResponsePlotSeries {
  name: string;
  samples: Float32Array;
  sampleRate: number;
}

export interface ResponsePlotProps {
  /** One or two responses: the first is the simulation in focus, the second the reference. A series with an empty name is not listed in the legend. */
  series: ResponsePlotSeries[];
  /** Fill the parent (which must have a definite height) instead of `height`. */
  fill?: boolean;
  /** Total height (readout row + plot) when not filling the parent, in CSS px. */
  height?: number;
  /** `blue` for a plot on a blue card (on-blue colours). */
  tone?: 'blue' | 'surface';
}

/**
 * ResponsePlot Component
 *
 * Schroeder energy decay of an impulse response (2 px line, dB axis from 0 to -60 or the data's
 * floor) over a shared time axis in ms or s. A crosshair follows the pointer, and
 * Left / Right (Shift for ten columns) / Home / End when the plot is focused; the readout above gives the
 * time and each series' value.
 *
 * Usage:
 * ```tsx
 * <ResponsePlot height={140} series={[{ name: 'Concrete ceiling', samples, sampleRate: 48000 }]} />
 * ```
 */
export function ResponsePlot({
  series,
  fill = false,
  height = CHART.RESPONSE_PLOT_HEIGHT + CHART.READOUT_HEIGHT,
  tone = 'surface',
}: ResponsePlotProps) {
  const plotRef = useRef<HTMLDivElement>(null);
  const clipId = useId();
  const { width, height: plotHeight } = useElementSize(plotRef);
  const [column, setColumn] = useState<number | null>(null);

  const left = CHART.PAD.LEFT;
  const right = width - CHART.PAD.RIGHT;
  const top = CHART.PAD.TOP;
  const bottom = plotHeight - CHART.PAD.BOTTOM;
  const columns = Math.max(2, Math.floor(right - left));
  const duration = Math.max(0, ...series.map((s) => s.samples.length / s.sampleRate));
  const time = timeAxisUnit(duration);

  const decay = useMemo(() => series.map((s) => energyDecayCurve(s.samples, s.sampleRate, columns)), [series, columns]);

  const valueAxis = useMemo(
    () => niceTicks(Math.min(CHART.DECAY_AXIS_DB, ...decay.flatMap((c) => c.levelDb)), 0),
    [decay],
  );
  const timeAxis = niceTicks(0, duration * time.perSecond);
  const timeTicks = timeAxis.ticks.filter((t) => t <= duration * time.perSecond + 1e-9);

  const yOf = linearScale([valueAxis.lo, valueAxis.hi], [bottom, top]);
  const xOfTime = linearScale([0, duration], [left, right]);
  const xOfColumn = (c: number) => left + (c / (columns - 1)) * (right - left);

  const at = column === null ? null : (column / (columns - 1)) * duration;
  const readoutValues = at === null ? [] : decay.map((curve) => {
    const last = curve.timeS[curve.timeS.length - 1];
    // a shorter series has nothing to read past its own end
    if (!curve.timeS.length || at > last + duration / columns) return '–';
    return `${curve.levelDb[nearestIndex(at, 0, last, curve.timeS.length)].toFixed(1)} dB`;
  });

  const move = (e: PointerEvent<SVGSVGElement>) => {
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setColumn(nearestIndex(x, left, right, columns));
  };

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    const step = e.shiftKey ? CHART.CROSSHAIR_FAST_STEP : 1;
    const current = column ?? 0;
    const next = e.key === 'ArrowRight' ? current + step : e.key === 'ArrowLeft' ? current - step : e.key === 'Home' ? 0 : e.key === 'End' ? columns - 1 : null;
    if (e.key === 'Escape') setColumn(null);
    if (next === null) return;
    e.preventDefault();
    setColumn(Math.min(columns - 1, Math.max(0, next)));
  };

  const valueCaption = 'Level [dB]';
  const legend = series.map((s, i) => ({ name: s.name, index: i })).filter((s) => s.name);
  const timeText = at === null ? '' : `${(at * time.perSecond).toFixed(time.unit === 'ms' ? 0 : 2)} ${time.unit}`;

  return (
    <div className={`chart-box${fill ? ' h-full' : ''}`} data-tone={tone} style={fill ? undefined : { height }}>
      <div className="chart-head" style={{ height: CHART.READOUT_HEIGHT }}>
        <div className="chart-readout">
          {at === null ? (
            <span>{valueCaption} · move over the plot</span>
          ) : (
            <>
              <span>{timeText}</span>
              {readoutValues.map((text, i) => <b key={series[i].name + i}>{text}</b>)}
            </>
          )}
        </div>
        {legend.length > 0 && (
          <div className="chart-legend">
            {legend.map((s) => (
              <span key={s.index}><i className={`chart-swatch chart-swatch--${s.index + 1}`} />{s.name}</span>
            ))}
          </div>
        )}
      </div>
      <div ref={plotRef} className="min-h-0 flex-1">
        {width > 0 && plotHeight > 0 && (
          <svg
            className="chart-svg"
            width={width}
            height={plotHeight}
            role="group"
            tabIndex={0}
            aria-label={`Energy decay${series.length > 1 ? `: ${series.map((s) => s.name).join(' and ')}` : ''}. Use the left and right arrow keys to read values.`}
            onPointerMove={move}
            onPointerDown={move}
            onPointerLeave={() => setColumn(null)}
            onKeyDown={onKeyDown}
            onFocus={() => setColumn((c) => c ?? 0)}
            onBlur={() => setColumn(null)}
          >
            <defs>
              <clipPath id={clipId}><rect x={left} y={top} width={Math.max(0, right - left)} height={Math.max(0, bottom - top)} /></clipPath>
            </defs>
            <text className="chart-tick" x={0} y={CHART.PAD.TOP - 4}>{valueCaption}</text>
            {valueAxis.ticks.map((tick) => (
              <g key={tick}>
                <line className="chart-grid" x1={left} x2={right} y1={yOf(tick)} y2={yOf(tick)} />
                <text className="chart-tick" x={left - 6} y={yOf(tick) + 3} textAnchor="end">{tick.toFixed(valueAxis.decimals)}</text>
              </g>
            ))}
            {timeTicks.map((tick) => (
              <text key={tick} className="chart-tick" x={xOfTime(tick / time.perSecond)} y={plotHeight - 5} textAnchor="middle">
                {tick.toFixed(timeAxis.decimals)}
              </text>
            ))}
            <text className="chart-tick" x={left - 6} y={plotHeight - 5} textAnchor="end">{time.unit}</text>
            <line className="chart-axis" x1={left} x2={left} y1={top} y2={bottom} />
            <line className="chart-axis" x1={left} x2={right} y1={bottom} y2={bottom} />
            <g clipPath={`url(#${clipId})`}>
              {decay.map((curve, i) => (
                <path
                  key={i}
                  className={`chart-line chart-line--thick chart-line--${i + 1}`}
                  d={linePath(curve.timeS.map((t, k) => ({ x: xOfTime(t), y: yOf(curve.levelDb[k]) })))}
                />
              ))}
            </g>
            {column !== null && <line className="chart-cross" x1={xOfColumn(column)} x2={xOfColumn(column)} y1={top} y2={bottom} />}
          </svg>
        )}
      </div>
    </div>
  );
}
