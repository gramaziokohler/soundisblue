/**
 * PffdtdPrecisionToggle Component
 *
 * Solver precision of a wave-based run (wave-based card, hybrid card's wave part), as one toggle:
 * off = single precision, on = double precision (the default). Its label names the precision it
 * is set to; hovering explains the trade-off (single: half the GPU memory, about 1.5x faster,
 * matches double down to a grid spacing of PFFDTD.SINGLE_MIN_SPACING_M, below it the lowest bands drift).
 */

'use client';

import { PFFDTD } from '@/utils/constants';
import type { PffdtdPrecision } from '@/types/pffdtd';
import { ToggleField } from '@/components/ui/ToggleField';
import { useDocHelp } from '@/hooks/useDocHelp';

interface PffdtdPrecisionToggleProps {
  precision: PffdtdPrecision;
  onChange: (precision: PffdtdPrecision) => void;
  disabled?: boolean;
  modified?: boolean;
  /** Colour of the switch when on (the card section's colour). */
  color?: string;
}

const PRECISION_HINT = 'Single precision stores each grid point in half the GPU memory and runs about 1.5x faster. '
  + `It matches double down to a ${(PFFDTD.SINGLE_MIN_SPACING_M * 100).toFixed(0)} cm grid spacing; `
  + 'on finer grids the lowest bands drift. Double precision is exact on any grid.';

export function PffdtdPrecisionToggle({ precision, onChange, disabled, modified, color }: PffdtdPrecisionToggleProps) {
  const double = precision === 'double';
  const docHelp = useDocHelp();
  return (
    <div title={PRECISION_HINT}>
      <ToggleField
        checked={double}
        onChange={(on) => onChange(on ? 'double' : 'single')}
        label={double ? 'Double precision' : 'Single precision'}
        help={docHelp('simulation.wave.precision')}
        modified={modified}
        disabled={disabled}
        color={color}
      />
    </div>
  );
}
