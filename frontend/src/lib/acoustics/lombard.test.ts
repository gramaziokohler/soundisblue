import { describe, expect, it } from 'vitest';
import { LEVEL_DBA, LOMBARD } from '@/utils/constants';
import { backgroundLevelAt, lombardApplies, lombardLevelDbA, lombardRaiseDb } from './lombard';

describe('backgroundLevelAt', () => {
  it('loses 20·log10(d) beyond 1 m for a positioned source', () => {
    expect(backgroundLevelAt([{ levelDbA: 60, distanceM: 1, isGlobal: false }])).toBeCloseTo(60);
    expect(backgroundLevelAt([{ levelDbA: 60, distanceM: 0.3, isGlobal: false }])).toBeCloseTo(60);
    expect(backgroundLevelAt([{ levelDbA: 60, distanceM: 10, isGlobal: false }])).toBeCloseTo(40);
  });

  it('keeps a global room tone at its own level wherever the talker is', () => {
    expect(backgroundLevelAt([{ levelDbA: 40, distanceM: 10, isGlobal: true }])).toBeCloseTo(40);
  });

  it('adds sources as energies', () => {
    const two = [
      { levelDbA: 50, distanceM: 1, isGlobal: false },
      { levelDbA: 50, distanceM: null, isGlobal: true },
    ];
    expect(backgroundLevelAt(two)).toBeCloseTo(50 + 10 * Math.log10(2));
  });

  it('never counts a source nearer than its minimum distance', () => {
    const at = (distanceM: number | null) => backgroundLevelAt([{ levelDbA: 65, distanceM, isGlobal: false, minDistanceM: 3 }]);
    expect(at(0)).toBeCloseTo(65 - 20 * Math.log10(3));
    expect(at(null)).toBeCloseTo(65 - 20 * Math.log10(3));
    expect(at(1)).toBeCloseTo(65 - 20 * Math.log10(3));
    expect(at(10)).toBeCloseTo(45); // farther than the minimum: the plain loss
    expect(backgroundLevelAt([{ levelDbA: 40, distanceM: 0, isGlobal: true, minDistanceM: 3 }])).toBeCloseTo(40);
  });

  it('is null without any source', () => {
    expect(backgroundLevelAt([])).toBeNull();
  });
});

describe('lombardRaiseDb', () => {
  it('is zero up to the onset, then rises with the slope, up to the maximum', () => {
    expect(lombardRaiseDb(null)).toBe(0);
    expect(lombardRaiseDb(30)).toBe(0);
    expect(lombardRaiseDb(LOMBARD.ONSET_DBA)).toBe(0);
    expect(lombardRaiseDb(65)).toBeCloseTo(LOMBARD.SLOPE_DB_PER_DB * 20); // 10 dB
    expect(lombardRaiseDb(100)).toBe(LOMBARD.MAX_RAISE_DB);
  });
});

describe('lombardApplies', () => {
  it('raises normal and raised talk only', () => {
    expect(lombardApplies('normal')).toBe(true);
    expect(lombardApplies('raised')).toBe(true);
    for (const effort of ['whisper', 'relaxed', 'loud', 'shouted', '', undefined]) {
      expect(lombardApplies(effort)).toBe(false);
    }
  });
});

describe('lombardLevelDbA', () => {
  const noisy = [{ levelDbA: 65, distanceM: 1, isGlobal: false }];

  it('raises normal talk over the background, within the speech band', () => {
    expect(lombardLevelDbA(60, 'normal', noisy)).toBeCloseTo(70);
    expect(lombardLevelDbA(84, 'raised', noisy)).toBe(LEVEL_DBA.CLAMP.speech[1]);
    expect(lombardLevelDbA(60, 'normal', [])).toBe(60);
  });

  it('leaves whispers and shouts alone', () => {
    expect(lombardLevelDbA(45, 'whisper', noisy)).toBe(45);
    expect(lombardLevelDbA(78, 'shouted', noisy)).toBe(78);
  });
});
