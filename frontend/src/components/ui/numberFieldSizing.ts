/**
 * Sizing helpers for `NumberField`: every number field is as wide as its content (the look of a sound
 * card's x / y / z fields), computed once here.
 */

/** Axis-letter gutter of a prefixed field (NumberField's `pl-4`, includes the prefix's own padding). */
const PREFIX_GUTTER_REM = 1;

/** Padding (4 px each side) and border (1 px each side) around the digits of a field without prefix. */
const PLAIN_CHROME_REM = 0.625;

/** Fewest characters a field is sized for, so an empty field (placeholder, cleared draft) can still be clicked. */
const MIN_FIELD_CHARS = 3;

/**
 * CSS width of a number field showing `text`: its prefix gutter (or padding) plus one `ch` per character.
 * `ch` resolves against the wrapper's 12 px mono font (`.number-field` in globals.css), so the width tracks
 * the digits. `hasPrefix` is true when the field draws an axis letter inside it.
 */
export function estimateNumberFieldWidth(text: string, hasPrefix: boolean): string {
  const chars = Math.max(text.length, MIN_FIELD_CHARS);
  return `calc(${hasPrefix ? PREFIX_GUTTER_REM : PLAIN_CHROME_REM}rem + ${chars}ch)`;
}

/**
 * The longest text a field shows for a value between `min` and `max` at `precision` decimals: sizes one box
 * that does not change width while a slider drags its value.
 */
export function widestNumberText(min: number, max: number, precision: number): string {
  const lo = min.toFixed(precision);
  const hi = max.toFixed(precision);
  return hi.length >= lo.length ? hi : lo;
}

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
