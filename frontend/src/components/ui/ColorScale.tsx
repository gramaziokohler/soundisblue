'use client';

/** Colour bar of a heatmap or field map with its metric, unit and band and its (editable) min and max bounds. */

import { NumberField } from '@/components/ui/NumberField';
import { estimateFieldWidthCh } from '@/components/ui/numberFieldSizing';
import { scaleGradientCss } from '@/lib/three/colormaps';
import type { ColorScaleId } from '@/types/colorScale';

/** Digits a read-only bound shows when the caller gives no decimals (field values span several magnitudes). */
const READ_ONLY_PRECISION = 2;
const DEFAULT_DECIMALS = 2;

interface ColorScaleProps {
  /** The metric's name. */
  label: string;
  /** Its unit, shown after the label. */
  unit?: string;
  /** The band the map shows (e.g. "250 Hz"), shown beside the bar. */
  band?: string;
  min: number;
  max: number;
  /** A bound is editable when its handler is given, read-only text otherwise. */
  onMinChange?: (value: number) => void;
  onMaxChange?: (value: number) => void;
  /** Decimals the bounds show (editable ones: default 2; read-only ones: two significant digits by default). */
  decimals?: number;
  scale: ColorScaleId;
  /** True when rendered on a solid generated (blue) card. */
  onBlueBackground?: boolean;
}

/**
 * The colour bar of a map (the chosen scale's gradient) with the values its ends stand for: editable
 * bounds, the metric with its unit, and the band. Used by the grid heatmap, the simulation result card's
 * gradient map and the wave-based card's field maps.
 */
export function ColorScale({
  label,
  unit,
  band,
  min,
  max,
  onMinChange,
  onMaxChange,
  decimals,
  scale,
  onBlueBackground = false,
}: ColorScaleProps) {
  // both bounds as wide as the wider one, digits in the mono font: the sound card's position fields' look
  const shownDecimals = decimals ?? DEFAULT_DECIMALS;
  const widthCh = estimateFieldWidthCh(min, max, shownDecimals, 1);
  const muted = { color: onBlueBackground ? 'var(--color-on-blue-muted)' : 'var(--color-secondary-hover)' };
  return (
    <div className="card-stack--tight">
      <div className="h-3.5 w-full" style={{ background: scaleGradientCss(scale), borderRadius: 'var(--radius-sm)' }} />
      <div className="flex items-end justify-between gap-1">
        <Bound
          value={min}
          decimals={decimals}
          widthCh={widthCh}
          onChange={onMinChange}
          label="Colour-bar minimum"
          onBlueBackground={onBlueBackground}
          muted={muted}
        />
        <div className="min-w-0 flex-1 pb-0.5 text-center text-[9px] leading-tight" style={muted}>
          <div>{unit ? `${label} (${unit})` : label}</div>
          {band && <div className="font-mono tabular-nums">{band}</div>}
        </div>
        <Bound
          value={max}
          decimals={decimals}
          widthCh={widthCh}
          onChange={onMaxChange}
          label="Colour-bar maximum"
          onBlueBackground={onBlueBackground}
          muted={muted}
        />
      </div>
    </div>
  );
}

/** One bound: a mono NumberField as PositionWidget's fields when editable, else mono text. */
function Bound({ value, decimals, widthCh, onChange, label, onBlueBackground, muted }: {
  value: number;
  decimals: number | undefined;
  widthCh: number;
  onChange: ((value: number) => void) | undefined;
  label: string;
  onBlueBackground: boolean;
  muted: { color: string };
}) {
  if (!onChange) {
    const text = decimals === undefined ? value.toPrecision(READ_ONLY_PRECISION) : value.toFixed(decimals);
    return (
      <span className="font-mono tabular-nums text-[10px]" style={muted} aria-label={label}>
        {text}
      </span>
    );
  }
  const shown = decimals ?? DEFAULT_DECIMALS;
  return (
    <NumberField
      value={parseFloat(value.toFixed(shown))}
      step={10 ** -shown}
      precision={shown}
      onBlueBackground={onBlueBackground}
      size="fit" // exception: a bound sits at the end of the colour bar and hugs its digits
      containerStyle={{ width: `${widthCh}ch`, fontVariantNumeric: 'tabular-nums' }}
      className="!text-xs"
      aria-label={label}
      onChange={onChange}
    />
  );
}
