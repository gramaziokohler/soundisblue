'use client';

/**
 * BandEditor
 *
 * Edits one material's absorption per octave band: a graph with one draggable point per band
 * (vertical drag, arrow keys on the focused point) and each coefficient as a number under its point.
 * Band labels appear once, on the x axis; a point takes its colour from the material gradient.
 *
 * Usage:
 * ```tsx
 * <BandEditor bands={[125, 250, 500]} values={coeffs} onChange={setCoeffs} />
 * ```
 */

import { useRef, type KeyboardEvent, type PointerEvent } from 'react';
import { NumberField } from '@/components/ui/NumberField';
import { bandX, clampBand, nudgeBand, plotYFromClient, valueFromY, withBand, yFromValue } from '@/lib/acoustics/band-editor';
import { bandLabel } from '@/lib/acoustics/custom-materials';
import { bandShortLabel } from '@/lib/acoustics/material-list';
import { getMaterialColorByAbsorption } from '@/utils/utils';
import { BAND_EDITOR, CUSTOM_MATERIAL } from '@/utils/constants';

export interface BandEditorProps {
  /** Centre frequency of each band in Hz. */
  bands: readonly number[];
  /** Absorption (0-1) of each band. */
  values: readonly number[];
  onChange: (values: number[]) => void;
  disabled?: boolean;
}

const { VIEW_W, VIEW_H, PAD_LEFT, PAD_RIGHT, PAD_TOP, PAD_BOTTOM, POINT_R, GRID_VALUES, FIELD_W } = BAND_EDITOR;
const PLOT_BOTTOM = VIEW_H - PAD_BOTTOM;
const PLOT_RIGHT = VIEW_W - PAD_RIGHT;
/** Baseline offset of the axis labels from the plot edge. */
const AXIS_LABEL_DROP = 3;

export function BandEditor({ bands, values, onChange, disabled = false }: BandEditorProps) {
  const svgRef = useRef<SVGSVGElement>(null);
  const draggedRef = useRef<number | null>(null);

  const xs = values.map((_, i) => bandX(i, values.length, PAD_LEFT, PLOT_RIGHT));
  const ys = values.map((v) => yFromValue(v, PAD_TOP, PLOT_BOTTOM));
  const line = values.map((_, i) => `${i === 0 ? 'M' : 'L'}${xs[i]} ${ys[i]}`).join('');

  const set = (index: number, value: number) => {
    if (value !== values[index]) onChange(withBand(values, index, value));
  };

  const dragTo = (index: number, clientY: number) => {
    const box = svgRef.current?.getBoundingClientRect();
    if (!box) return;
    set(index, valueFromY(plotYFromClient(clientY, box.top, box.height, VIEW_H), PAD_TOP, PLOT_BOTTOM));
  };

  const onPointerDown = (index: number, e: PointerEvent<SVGCircleElement>) => {
    if (disabled) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    e.currentTarget.focus();
    draggedRef.current = index;
    dragTo(index, e.clientY);
  };

  const onKeyDown = (index: number, e: KeyboardEvent<SVGCircleElement>) => {
    if (disabled) return;
    const next = nudgeBand(values[index], e.key);
    if (next === null) return;
    e.preventDefault();
    set(index, next);
  };

  return (
    <div className="band-editor">
      <svg ref={svgRef} className="band-editor-plot" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="group" aria-label="Absorption per octave band">
        {GRID_VALUES.map((g) => {
          const y = yFromValue(g, PAD_TOP, PLOT_BOTTOM);
          return (
            <g key={g}>
              <line className="band-editor-grid" x1={PAD_LEFT} x2={PLOT_RIGHT} y1={y} y2={y} />
              <text className="band-editor-axis" x={PAD_LEFT - 2 * AXIS_LABEL_DROP} y={y + AXIS_LABEL_DROP} textAnchor="end">{g.toFixed(1)}</text>
            </g>
          );
        })}
        {values.map((_, i) => (
          <g key={`band-${i}`}>
            <line className="band-editor-grid" x1={xs[i]} x2={xs[i]} y1={PAD_TOP} y2={PLOT_BOTTOM} />
            <text className="band-editor-axis" x={xs[i]} y={VIEW_H - AXIS_LABEL_DROP - 1} textAnchor="middle">
              {bands[i] !== undefined ? bandShortLabel(bands[i]) : ''}
            </text>
          </g>
        ))}
        <text className="band-editor-axis" x={PAD_LEFT - 2 * AXIS_LABEL_DROP} y={VIEW_H - AXIS_LABEL_DROP - 1} textAnchor="end">Hz</text>
        <path className="band-editor-line" d={line} />
        {values.map((v, i) => (
          <circle
            key={`point-${i}`}
            className="band-editor-point"
            data-disabled={disabled || undefined}
            cx={xs[i]}
            cy={ys[i]}
            r={POINT_R}
            fill={getMaterialColorByAbsorption(v)}
            role="slider"
            tabIndex={disabled ? -1 : 0}
            aria-label={bands[i] !== undefined ? bandLabel(bands[i]) : `Band ${i + 1}`}
            aria-orientation="vertical"
            aria-disabled={disabled}
            aria-valuemin={CUSTOM_MATERIAL.COEFF_MIN}
            aria-valuemax={CUSTOM_MATERIAL.COEFF_MAX}
            aria-valuenow={v}
            aria-valuetext={v.toFixed(2)}
            onPointerDown={(e) => onPointerDown(i, e)}
            onPointerMove={(e) => draggedRef.current === i && dragTo(i, e.clientY)}
            onPointerUp={() => { draggedRef.current = null; }}
            onPointerCancel={() => { draggedRef.current = null; }}
            onLostPointerCapture={() => { draggedRef.current = null; }}
            onKeyDown={(e) => onKeyDown(i, e)}
          />
        ))}
      </svg>
      <div className="band-editor-fields">
        {values.map((v, i) => (
          <NumberField
            key={i}
            value={v}
            disabled={disabled}
            aria-label={`${bands[i] !== undefined ? bandLabel(bands[i]) : `Band ${i + 1}`} absorption`}
            onChange={(n) => set(i, clampBand(n))}
            containerStyle={{
              // exception: one box per band, laid over the plot at the band's x position (width set by the plot)
              position: 'absolute',
              left: `${(xs[i] / VIEW_W) * 100}%`,
              width: FIELD_W,
              marginLeft: -FIELD_W / 2,
            }}
          />
        ))}
      </div>
    </div>
  );
}
