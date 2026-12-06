import { describe, expect, it } from 'vitest';
import { estimateNumberFieldWidth, widestNumberText } from './numberFieldSizing';

/** Pulls the character count and the fixed rem part out of `calc(<rem>rem + <n>ch)`. */
function parse(width: string): { rem: number; ch: number } {
  const match = /^calc\(([\d.]+)rem \+ ([\d.]+)ch\)$/.exec(width);
  if (!match) throw new Error(`unexpected width: ${width}`);
  return { rem: Number(match[1]), ch: Number(match[2]) };
}

describe('estimateNumberFieldWidth', () => {
  it('grows with digits, the sign and decimals', () => {
    const ch = (text: string) => parse(estimateNumberFieldWidth(text, true)).ch;
    expect(ch((10).toFixed(2))).toBeGreaterThan(ch((1).toFixed(2)));
    expect(ch((100).toFixed(2))).toBeGreaterThan(ch((10).toFixed(2)));
    expect(ch((-1).toFixed(2))).toBeGreaterThan(ch((1).toFixed(2)));
    expect(ch((1).toFixed(2))).toBeGreaterThan(ch((1).toFixed(0)) - 1);
    expect(ch((12.3456).toFixed(3))).toBeGreaterThan(ch((12.3456).toFixed(1)));
  });

  it('reserves the axis-letter gutter only for a prefixed field', () => {
    const prefixed = parse(estimateNumberFieldWidth('1.00', true));
    const plain = parse(estimateNumberFieldWidth('1.00', false));
    expect(prefixed.rem).toBe(1);
    expect(prefixed.ch).toBe(plain.ch);
    expect(plain.rem).toBeLessThan(prefixed.rem);
  });

  it('keeps an empty field wide enough to click', () => {
    const empty = parse(estimateNumberFieldWidth('', false));
    expect(empty.ch).toBeGreaterThanOrEqual(3);
    expect(parse(estimateNumberFieldWidth('7', false)).ch).toBe(empty.ch);
  });
});

describe('widestNumberText', () => {
  it('returns the longest displayed bound, so a range sizes one stable box', () => {
    expect(widestNumberText(0, 100, 1)).toBe('100.0');
    expect(widestNumberText(-60, 6, 0)).toBe('-60');
    expect(widestNumberText(0, 1, 2)).toBe('1.00');
  });
});
