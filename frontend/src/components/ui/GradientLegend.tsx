'use client';

/** Colour bar of a gradient map with editable min and max bounds, used by the simulation result card. */

import { NumberField } from '@/components/ui/NumberField';
import { estimateFieldWidthCh } from '@/components/ui/numberFieldSizing';
import { GradientMapManager } from '@/lib/three/gradient-map-manager';

interface GradientLegendProps {
  /** Shown between the bounds (the metric's name and unit). */
  label: string;
  min: number;
  max: number;
  onMinChange: (value: number) => void;
  onMaxChange: (value: number) => void;
  /** Decimals the bounds show. */
  decimals?: number;
}

/**
 * The colour bar of a gradient map (GradientMapManager's scale) with its editable bounds — the
 * values the map's ends stand for. Used by the simulation result card (grid listeners).
 */
export function GradientLegend({ label, min, max, onMinChange, onMaxChange, decimals = 2 }: GradientLegendProps) {
  // both bounds as wide as the wider one, digits in the mono font: the sound card's position fields' look
  const widthCh = estimateFieldWidthCh(min, max, decimals, 1);
  return (
    <div className="card-stack--tight">
      <div className="h-3.5 w-full rounded" style={{ background: GradientMapManager.CSS_GRADIENT }} />
      <div className="flex items-end justify-between gap-1">
        <BoundField value={min} decimals={decimals} widthCh={widthCh} onChange={onMinChange} />
        <span className="text-[9px] pb-0.5" style={{ color: 'var(--color-on-blue-muted)' }}>{label}</span>
        <BoundField value={max} decimals={decimals} widthCh={widthCh} onChange={onMaxChange} />
      </div>
    </div>
  );
}

/** One editable bound, styled as PositionWidget's fields. */
function BoundField({ value, decimals, widthCh, onChange }: {
  value: number;
  decimals: number;
  widthCh: number;
  onChange: (value: number) => void;
}) {
  return (
    <NumberField
      value={parseFloat(value.toFixed(decimals))}
      step={10 ** -decimals}
      precision={decimals}
      onBlueBackground
      containerStyle={{ width: `${widthCh}ch`, fontFamily: 'var(--font-mono)', fontSize: '0.75rem' }}
      className="!text-xs"
      onChange={onChange}
    />
  );
}
