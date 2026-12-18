import { describe, expect, it } from 'vitest';
import { sourceLevelsOf } from './source-levels';

describe('sourceLevelsOf', () => {
  // dB(A) at 1 m of each sound.
  const levels: Record<string, number> = { s1: 80, s2: 80, s3: 92 };
  const levelOf = (id: string) => levels[id];

  it('a sound level is its dB(A) at 1 m; sounds of one source add in energy', () => {
    expect(sourceLevelsOf({ a: ['s1'] }, levelOf, new Set()).a).toBeCloseTo(80, 6);
    const both = sourceLevelsOf({ a: ['s1', 's2'] }, levelOf, new Set());
    expect(both.a).toBeCloseTo(80 + 10 * Math.log10(2), 6);
  });

  it('muted / not-soloed sounds are dropped; a fully silenced source is null', () => {
    const out = sourceLevelsOf({ a: ['s1', 's2'], b: ['s3'] }, levelOf, new Set(['s2', 's3']));
    expect(out.a).toBeCloseTo(80, 6);
    expect(out.b).toBeNull();
  });

  it('deleted sounds are ignored', () => {
    expect(sourceLevelsOf({ a: ['gone'] }, levelOf, new Set()).a).toBeNull();
  });
});
