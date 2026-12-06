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
import { HoverTip } from '@/components/ui/HoverTip';
import { ToggleField } from '@/components/ui/ToggleField';
import { useDocHelp } from '@/hooks/useDocHelp';

interface PffdtdPrecisionToggleProps {
  precision: PffdtdPrecision;
  onChange: (precision: PffdtdPrecision) => void;
  disabled?: boolean;
  modified?: boolean;
  /** Colour of the switch when on (the card section's colour). */
  color?: string;
  /** The card is generated (solid blue): the section colour is dropped for the on-blue switch. */
  onBlueBackground?: boolean;
}

const PRECISION_HINT = 'Single precision stores each grid point in half the GPU memory and runs about 1.5x faster. '
  + `It matches double down to a ${(PFFDTD.SINGLE_MIN_SPACING_M * 100).toFixed(0)} cm grid spacing; `
  + 'on finer grids the lowest bands drift. Double precision is exact on any grid.';

export function PffdtdPrecisionToggle({ precision, onChange, disabled, modified, color, onBlueBackground = false }: PffdtdPrecisionToggleProps) {
  const double = precision === 'double';
  const docHelp = useDocHelp();
  return (
    <HoverTip label={PRECISION_HINT}>
      <div>
        <ToggleField
          checked={double}
          onChange={(on) => onChange(on ? 'double' : 'single')}
          label={double ? 'Double precision' : 'Single precision'}
          help={docHelp('simulation.wave.precision')}
          modified={modified}
          disabled={disabled}
          color={color}
          onBlueBackground={onBlueBackground}
        />
      </div>
    </HoverTip>
  );
}
