import { describe, expect, it } from 'vitest';
import type { ImpulseResponseMetadata, SourceReceiverIRMapping } from '@/types/audio';
import { GRID_LISTENER_CONFIG, RT_METER } from '@/utils/constants';
import {
  estimateRtBands, isOutsideTarget, rtAxisMax, rtHeadline, simulatedRtBands, withoutGridPoints, withTargetEdge,
} from './rt-estimate';

const BOX = { min: [0, 0, 0] as [number, number, number], max: [10, 5, 3] as [number, number, number] };
const BANDS = RT_METER.BANDS_HZ;

/** Eyring for the 10 x 5 x 3 m box (V = 150 m3, S = 190 m2) with a mean absorption. */
const eyring = (alpha: number) => (0.161 * 150) / (-190 * Math.log(1 - alpha));

describe('estimateRtBands', () => {
  it('gives the textbook Eyring time in every band for a uniform absorption', () => {
    const bands = estimateRtBands(BOX, [{ absorption: 0.2, coeffs: BANDS.map(() => 0.2), center_freqs: [...BANDS] }], BANDS);
    expect(bands).toHaveLength(BANDS.length);
    expect(bands?.map((b) => b.hz)).toEqual([...BANDS]);
    for (const band of bands ?? []) expect(band.seconds).toBeCloseTo(eyring(0.2), 6);
    expect(bands?.[0].seconds).toBeCloseTo(0.57, 2);
  });

  it('takes a plain mean over the assigned materials, per band', () => {
    const a = { absorption: 0.1, coeffs: [0.1, 0.1, 0.1, 0.1, 0.1, 0.1, 0.1], center_freqs: [...BANDS] };
    const b = { absorption: 0.3, coeffs: [0.3, 0.3, 0.3, 0.3, 0.3, 0.3, 0.3], center_freqs: [...BANDS] };
    const bands = estimateRtBands(BOX, [a, a, b], BANDS);
    expect(bands?.[2].seconds).toBeCloseTo(eyring((0.1 + 0.1 + 0.3) / 3), 6);
  });

  it('aligns a material with fewer coefficients to its own bands and falls back to its broadband value past them', () => {
    // Six coefficients without centre frequencies read as 125 Hz to 4 kHz; the 8 kHz band uses the broadband value.
    const six = { absorption: 0.5, coeffs: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6] };
    const bands = estimateRtBands(BOX, [six], BANDS);
    expect(bands?.[0].seconds).toBeCloseTo(eyring(0.1), 6); // 125 Hz
    expect(bands?.[3].seconds).toBeCloseTo(eyring(0.4), 6); // 1 kHz
    expect(bands?.[5].seconds).toBeCloseTo(eyring(0.6), 6); // 4 kHz
    expect(bands?.[6].seconds).toBeCloseTo(eyring(0.5), 6); // 8 kHz: broadband

    // Coefficients with their own centre frequencies land on those bands only.
    const sparse = { absorption: 0.9, coeffs: [0.2, 0.4], center_freqs: [500, 2000] };
    const aligned = estimateRtBands(BOX, [sparse], BANDS);
    expect(aligned?.[2].seconds).toBeCloseTo(eyring(0.2), 6);
    expect(aligned?.[4].seconds).toBeCloseTo(eyring(0.4), 6);
    expect(aligned?.[0].seconds).toBeCloseTo(eyring(0.9), 6);
  });

  it('keeps the absorption inside the range the hybrid estimate uses', () => {
    const bands = estimateRtBands(BOX, [{ absorption: 1, coeffs: BANDS.map(() => 1), center_freqs: [...BANDS] }], BANDS);
    expect(bands?.[0].seconds).toBeGreaterThan(0);
    expect(Number.isFinite(bands?.[0].seconds)).toBe(true);
  });

  it('is null without a region box, with a degenerate box, or without assigned material', () => {
    const material = { absorption: 0.2 };
    expect(estimateRtBands(null, [material], BANDS)).toBeNull();
    expect(estimateRtBands(undefined, [material], BANDS)).toBeNull();
    expect(estimateRtBands({ min: [0, 0, 0], max: [1, 0, 1] }, [material], BANDS)).toBeNull();
    expect(estimateRtBands(BOX, [], BANDS)).toBeNull();
  });
});

describe('simulatedRtBands', () => {
  const t30 = (values: Array<number | null>) => ({ frequencies: [...BANDS], values: { T30: values } });

  it('maps the simulated T30 to the meter bands by frequency', () => {
    const bands = simulatedRtBands(t30([1.1, 1.0, 0.9, 0.8, 0.7, 0.6, 0.5]), BANDS);
    expect(bands).toEqual(BANDS.map((hz, i) => ({ hz, seconds: [1.1, 1.0, 0.9, 0.8, 0.7, 0.6, 0.5][i] })));
  });

  it('reads each value at its own frequency, whatever the order or range of the metric bands', () => {
    const bands = simulatedRtBands({ frequencies: [1000, 500, 16000], values: { T30: [0.8, 0.9, 0.1] } }, BANDS);
    expect(bands).toEqual([{ hz: 500, seconds: 0.9 }, { hz: 1000, seconds: 0.8 }]);
  });

  it('skips the bands without a T30', () => {
    const bands = simulatedRtBands(t30([null, 1.0, null, 0.8, Number.NaN, 0.6, 0.5]), BANDS);
    expect(bands?.map((b) => b.hz)).toEqual([250, 1000, 4000, 8000]);
  });

  it('is null without metrics or when no band has a T30', () => {
    expect(simulatedRtBands(null, BANDS)).toBeNull();
    expect(simulatedRtBands(undefined, BANDS)).toBeNull();
    expect(simulatedRtBands(t30(BANDS.map(() => null)), BANDS)).toBeNull();
    expect(simulatedRtBands({ frequencies: [], values: { T30: [] } }, BANDS)).toBeNull();
  });
});

describe('withoutGridPoints', () => {
  // Only the receiver ids matter here; the metadata is passed through untouched.
  const ir = {} as ImpulseResponseMetadata;
  it('drops the grid listener points and the sources left without a receiver', () => {
    const mapping: SourceReceiverIRMapping = {
      a: { r1: ir, [`${GRID_LISTENER_CONFIG.ID_PREFIX}g-0`]: ir },
      b: { [`${GRID_LISTENER_CONFIG.ID_PREFIX}g-1`]: ir },
    };
    expect(withoutGridPoints(mapping)).toEqual({ a: { r1: ir } });
  });
  it('passes an absent mapping through', () => {
    expect(withoutGridPoints(undefined)).toBeUndefined();
  });
});

describe('rtHeadline', () => {
  it('is the mean of the 500 Hz and 1 kHz values', () => {
    const bands = BANDS.map((hz, i) => ({ hz, seconds: i === 2 ? 0.6 : i === 3 ? 0.8 : 9 }));
    expect(rtHeadline(bands)).toBeCloseTo(0.7, 9);
  });

  it('is null when neither headline band is present', () => {
    expect(rtHeadline([{ hz: 125, seconds: 1 }])).toBeNull();
    expect(rtHeadline([])).toBeNull();
  });
});

describe('isOutsideTarget', () => {
  const target = { min: 0.4, max: 1.0 };
  it('is false inside the range, edges included', () => {
    expect(isOutsideTarget(0.4, target)).toBe(false);
    expect(isOutsideTarget(0.7, target)).toBe(false);
    expect(isOutsideTarget(1.0, target)).toBe(false);
  });
  it('is true below and above it', () => {
    expect(isOutsideTarget(0.39, target)).toBe(true);
    expect(isOutsideTarget(1.01, target)).toBe(true);
  });
});

describe('rtAxisMax', () => {
  it('rounds the highest value or target up to the axis step', () => {
    const bands = [{ hz: 125, seconds: 1.2 }, { hz: 250, seconds: 0.8 }];
    expect(rtAxisMax(bands, { min: 0.4, max: 1 })).toBeCloseTo(1.5, 9);
    expect(rtAxisMax(bands, { min: 0.4, max: 2.2 })).toBeCloseTo(2.5, 9);
  });
});

describe('withTargetEdge', () => {
  const target = { min: 0.4, max: 1.0 };
  it('sets the edited edge', () => {
    expect(withTargetEdge(target, 'min', 0.6)).toEqual({ min: 0.6, max: 1.0 });
    expect(withTargetEdge(target, 'max', 1.5)).toEqual({ min: 0.4, max: 1.5 });
  });
  it('keeps min below max by one step', () => {
    expect(withTargetEdge(target, 'min', 2).min).toBeCloseTo(1.0 - RT_METER.TARGET_STEP_S, 9);
    expect(withTargetEdge(target, 'max', 0.1).max).toBeCloseTo(0.4 + RT_METER.TARGET_STEP_S, 9);
  });
  it('stays inside the allowed range', () => {
    expect(withTargetEdge(target, 'min', -3).min).toBe(RT_METER.TARGET_RANGE_S.min);
    expect(withTargetEdge(target, 'max', 99).max).toBe(RT_METER.TARGET_RANGE_S.max);
  });
});
