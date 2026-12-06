import { describe, expect, it } from 'vitest';
import { splitTipLabel } from '@/utils/hoverTipText';
import { HOVER_TIP } from '@/utils/constants';

const LONG = 'How often activities repeat, how many sounds overlap and how loud the whole scene is overall';

describe('splitTipLabel', () => {
  it('splits a lead-in ending in a colon from the rest', () => {
    expect(splitTipLabel(`How busy the sound scene is: ${LONG}.`)).toEqual({
      title: 'How busy the sound scene is:',
      body: `${LONG}.`,
    });
  });

  it('keeps a short label whole as the title', () => {
    expect(splitTipLabel('Reset zoom')).toEqual({ title: 'Reset zoom', body: '' });
  });

  it('keeps a short label with a trailing colon as the title', () => {
    expect(splitTipLabel('Volume:')).toEqual({ title: 'Volume:', body: '' });
  });

  it('makes a long text with no lead-in all body', () => {
    expect(splitTipLabel(`${LONG}.`)).toEqual({ title: '', body: `${LONG}.` });
  });

  it('uses a short first line of a multi-line text as the title', () => {
    expect(splitTipLabel(`Receivers\n${LONG}.`)).toEqual({ title: 'Receivers', body: `${LONG}.` });
  });

  it('prefers the colon lead-in over the first line', () => {
    expect(splitTipLabel('Grid spacing:\nSmaller cells resolve more detail.')).toEqual({
      title: 'Grid spacing:',
      body: 'Smaller cells resolve more detail.',
    });
  });

  it('makes a multi-line text whose first line is long all body', () => {
    const text = `${LONG}.\nSecond line.`;
    expect(splitTipLabel(text)).toEqual({ title: '', body: text });
  });

  it('does not split inside keys, times, urls or ratios', () => {
    for (const text of ['Ctrl+Z', 'Ends at 12:30', 'https://example.com/docs', 'Aspect 1:2']) {
      expect(splitTipLabel(text)).toEqual({ title: text, body: '' });
    }
    const longTime = `Meeting starts at 12:30 and goes on for a long time, see ${LONG}`;
    expect(splitTipLabel(longTime)).toEqual({ title: '', body: longTime });
  });

  it('ignores a lead-in that is only a number or has no letters', () => {
    const text = `12: ${LONG}`;
    expect(splitTipLabel(text)).toEqual({ title: '', body: text });
  });

  it('ignores a colon beyond the title limit', () => {
    const lead = 'x'.repeat(HOVER_TIP.TITLE_MAX_CHARS);
    const text = `${lead}: ${LONG}`;
    expect(splitTipLabel(text)).toEqual({ title: '', body: text });
  });

  it('ignores a lead-in that spans a sentence end', () => {
    const text = `Saved. Next: ${LONG}`;
    expect(splitTipLabel(text)).toEqual({ title: '', body: text });
  });

  it('trims leading and trailing whitespace', () => {
    expect(splitTipLabel(`  Mode:   ${LONG}  \n`)).toEqual({ title: 'Mode:', body: LONG });
    expect(splitTipLabel('  Reset zoom \n')).toEqual({ title: 'Reset zoom', body: '' });
  });

  it('returns empty parts for an empty label', () => {
    expect(splitTipLabel('   ')).toEqual({ title: '', body: '' });
  });
});
