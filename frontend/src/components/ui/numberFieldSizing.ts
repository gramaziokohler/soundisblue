/**
 * Sizing helpers for the `size="fit"` exceptions of `NumberField` (slider value boxes, the
 * object explorer's scattering column, the colour-scale bounds) — they keep those fields just
 * wide enough for their content. Every other field uses `--number-field-width`.
 */

/** Number of decimal places implied by a step value (0.5 -> 1, 0.1 -> 1, 1 -> 0). */
export function decimalsFromStep(step: number): number {
  if (!Number.isFinite(step) || step <= 0) return 0;
  const str = step.toString();
  const dotIndex = str.indexOf(".");
  return dotIndex === -1 ? 0 : str.length - dotIndex - 1;
}

/**
 * Approximate character width for an editable numeric field, based on its value range.
 * `buffer` accounts for the field's own padding/cursor room — pass a smaller buffer when
 * no unit is shown inline next to the digits (e.g. unit rendered on its own line below).
 */
export function estimateFieldWidthCh(min: number, max: number, precision: number, buffer = 1.5): number {
  const maxAbs = Math.max(Math.abs(min), Math.abs(max), 1);
  const intDigits = Math.floor(Math.log10(maxAbs)) + 1;
  const hasNegative = min < 0;
  const decimalChars = precision > 0 ? precision + 1 : 0;
  return intDigits + decimalChars + (hasNegative ? 1 : 0) + buffer;
}
