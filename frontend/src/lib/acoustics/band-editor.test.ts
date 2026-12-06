import { describe, expect, it } from 'vitest';
import { bandX, clampBand, nudgeBand, plotYFromClient, valueFromY, withBand, yFromValue } from './band-editor';

describe('clampBand', () => {
  it('limits to 0..1', () => {
    expect(clampBand(-0.3)).toBe(0);
    expect(clampBand(1.7)).toBe(1);
  });

  it('snaps to the step without float noise', () => {
    expect(clampBand(0.074)).toBe(0.07);
    expect(clampBand(0.1 + 0.2)).toBe(0.3);
  });

  it('reads a non-number as 0', () => {
    expect(clampBand(Number.NaN)).toBe(0);
  });
});

describe('value <-> y', () => {
  it('maps 1 to the top and 0 to the bottom', () => {
    expect(yFromValue(1, 8, 112)).toBe(8);
    expect(yFromValue(0, 8, 112)).toBe(112);
    expect(yFromValue(0.5, 8, 112)).toBe(60);
  });

  it('inverts, snapped to the step', () => {
    expect(valueFromY(60, 8, 112)).toBe(0.5);
    expect(valueFromY(8, 8, 112)).toBe(1);
    expect(valueFromY(112, 8, 112)).toBe(0);
  });

  it('clamps a pointer beyond the plot', () => {
    expect(valueFromY(-40, 8, 112)).toBe(1);
    expect(valueFromY(400, 8, 112)).toBe(0);
  });
});

describe('plotYFromClient', () => {
  it('scales the screen offset to plot units', () => {
    expect(plotYFromClient(150, 100, 200, 130)).toBe(32.5);
  });

  it('is 0 for a collapsed box', () => {
    expect(plotYFromClient(150, 100, 0, 130)).toBe(0);
  });
});

describe('bandX', () => {
  it('spreads bands evenly between the edges', () => {
    expect([0, 1, 2].map((i) => bandX(i, 3, 10, 110))).toEqual([10, 60, 110]);
  });

  it('centres a single band', () => {
    expect(bandX(0, 1, 10, 110)).toBe(60);
  });
});

describe('nudgeBand', () => {
  it('moves one step with the arrows', () => {
    expect(nudgeBand(0.5, 'ArrowUp')).toBe(0.51);
    expect(nudgeBand(0.5, 'ArrowRight')).toBe(0.51);
    expect(nudgeBand(0.5, 'ArrowDown')).toBe(0.49);
    expect(nudgeBand(0.5, 'ArrowLeft')).toBe(0.49);
  });

  it('moves a tenth with the page keys and jumps to the ends', () => {
    expect(nudgeBand(0.5, 'PageUp')).toBe(0.6);
    expect(nudgeBand(0.5, 'PageDown')).toBe(0.4);
    expect(nudgeBand(0.5, 'Home')).toBe(0);
    expect(nudgeBand(0.5, 'End')).toBe(1);
  });

  it('stays inside the range', () => {
    expect(nudgeBand(1, 'ArrowUp')).toBe(1);
    expect(nudgeBand(0, 'ArrowDown')).toBe(0);
  });

  it('ignores other keys', () => {
    expect(nudgeBand(0.5, 'a')).toBeNull();
  });
});

describe('withBand', () => {
  it('replaces one entry without touching the input', () => {
    const values = [0.1, 0.2, 0.3];
    expect(withBand(values, 1, 0.9)).toEqual([0.1, 0.9, 0.3]);
    expect(values).toEqual([0.1, 0.2, 0.3]);
  });
});
