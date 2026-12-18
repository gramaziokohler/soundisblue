import { readFileSync } from 'fs';
import { describe, expect, it } from 'vitest';
import {
  aWeightedDb,
  bandLevelsAt1m,
  bandLevelsAtReceiver,
  levelForRoomTarget,
  listenerMetricsAt,
  metricSoundsOf,
  modulationTransferIndices,
  prepareListenerScene,
  receiverSti,
  silencedSoundIds,
  stiFromMtf,
  type MetricSceneCard,
  type MetricSceneSound,
  type MetricSound,
  type SceneTimeline,
} from './speech-metrics';
import { SPEECH_METRICS } from '@/utils/constants';
import type { SpeechTransfer } from '@/types/audio';

/** The shared vectors sti.py passes too (backend/tests/test_sti.py). */
interface StiCase {
  name: string;
  mtf: Array<number[] | null>;
  speech_db: number[] | null;
  noise_db: number[] | null;
  expected_sti: number | null;
  expected_mti: Array<number | null>;
}
const VECTORS = (JSON.parse(readFileSync(
  new URL('../../../../backend/tests/fixtures/room_acoustics/sti_vectors.json', import.meta.url), 'utf-8',
)) as { cases: StiCase[] }).cases;

const TOLERANCE_DIGITS = 4; // toBeCloseTo: |a - b| < 0.5e-4
const BANDS = [...SPEECH_METRICS.BANDS_HZ];
const NOISE_FREE_MTF = VECTORS.find((c) => c.name === 'noise_free')!.mtf as number[][];
const zeros = () => BANDS.map(() => 0);
const PAIR: SpeechTransfer = { bands: BANDS, mtf: NOISE_FREE_MTF, gain_db: zeros() };
const pairAt = (id: string) => (id === 's1' || id === 's2' ? PAIR : null);

describe('STI (IEC 60268-16:2020), shared vectors with sti.py', () => {
  for (const c of VECTORS) {
    it(`matches sti.py: ${c.name}`, () => {
      const sti = stiFromMtf(c.mtf, c.speech_db, c.noise_db);
      if (c.expected_sti === null) expect(sti).toBeNull();
      else expect(sti).toBeCloseTo(c.expected_sti, TOLERANCE_DIGITS);
      const mti = modulationTransferIndices(c.mtf, c.speech_db, c.noise_db);
      c.expected_mti.forEach((expected, k) => {
        if (expected === null) expect(mti[k]).toBeNull();
        else expect(mti[k]).toBeCloseTo(expected, TOLERANCE_DIGITS);
      });
    });
  }
});

describe('band levels', () => {
  it('a sound without a level profile has a flat spectrum whose A-weighted sum is its level', () => {
    const bands = bandLevelsAt1m(60, undefined);
    expect(new Set(bands.map((b) => b.toFixed(9))).size).toBe(1);
    expect(aWeightedDb(bands)).toBeCloseTo(60, 9);
    // an incomplete profile (a rate that could not hold the bank) reads as flat too
    expect(bandLevelsAt1m(60, [null, null, null, null, null, null, null])).toEqual(bands);
  });

  it('adds the measured octave spectrum and the pair gains', () => {
    const profile = [-20, -10, -5, -3, -6, -9, -15];
    expect(bandLevelsAt1m(70, profile)).toEqual(profile.map((o) => 70 + o));
    const gains = [-1, -2, -3, -4, -5, -6, -7];
    expect(bandLevelsAtReceiver([1, 1, 1, 1, 1, 1, 1], gains)).toEqual([0, -1, -2, -3, -4, -5, -6]);
    expect(bandLevelsAtReceiver(zeros(), [0, 0, 0, 0, 0, null, null])).toBeNull();
  });
});

/** A sound at a source, flat, playing [start, end) of a 10 s scene. */
function sound(id: string, levelDbA: number, intervals: Array<[number, number]>, extra: Partial<MetricSound> = {}): MetricSound {
  return { id, levelDbA, octaveDb: undefined, sourceId: 's1', isGlobal: false, talkerKey: null, label: id, intervals, ...extra };
}
const SCENE_SEC = 10;
const WHOLE: Array<[number, number]> = [[0, SCENE_SEC]];

describe('SPL at a listener', () => {
  it('is the LAeq over the scene: each sound weighted by its share of the scene time', () => {
    const half = listenerMetricsAt(prepareListenerScene([sound('a', 60, [[0, 5]])], SCENE_SEC), pairAt);
    expect(half.spl).toBeCloseTo(60 - 10 * Math.log10(2), 6);
    const two = listenerMetricsAt(prepareListenerScene([sound('a', 60, WHOLE), sound('b', 60, [[0, 5]])], SCENE_SEC), pairAt);
    expect(two.spl).toBeCloseTo(60 + 10 * Math.log10(1.5), 6);
    // the A-weighted band parts add up to the SPL in energy
    expect(10 * Math.log10(two.splBands!.reduce((sum, db) => sum + 10 ** (db / 10), 0))).toBeCloseTo(two.spl!, 9);
  });

  it('adds the pair gains; a global room tone keeps its level (gain 0)', () => {
    const quiet: SpeechTransfer = { ...PAIR, gain_db: BANDS.map(() => -10) };
    const at = () => quiet;
    expect(listenerMetricsAt(prepareListenerScene([sound('a', 60, WHOLE)], SCENE_SEC), at).spl).toBeCloseTo(50, 6);
    const tone = sound('t', 40, WHOLE, { isGlobal: true, sourceId: null });
    expect(listenerMetricsAt(prepareListenerScene([tone], SCENE_SEC), at).spl).toBeCloseTo(40, 6);
  });

  it('leaves out a sound at no simulated source, and says so', () => {
    const out = listenerMetricsAt(prepareListenerScene([sound('a', 60, WHOLE), sound('x', 90, WHOLE, { sourceId: 's9' })], SCENE_SEC), pairAt);
    expect(out.spl).toBeCloseTo(60, 6);
    expect(out.unplacedIds).toEqual(['x']);
  });
});

describe('STI at a listener', () => {
  const talker = (id: string, level: number, intervals: Array<[number, number]>, extra: Partial<MetricSound> = {}) =>
    sound(id, level, intervals, { talkerKey: `card:${id}`, ...extra });

  it('a talker alone gets the level-dependent STI of its pair', () => {
    const out = listenerMetricsAt(prepareListenerScene([talker('a', 60, WHOLE)], SCENE_SEC), pairAt);
    const speech = bandLevelsAt1m(60, undefined);
    expect(out.talkers).toHaveLength(1);
    expect(out.talkers[0].sti).toBeCloseTo(stiFromMtf(NOISE_FREE_MTF, speech, null)!, 9);
    expect(out.sti).toBeCloseTo(out.talkers[0].sti!, 9);
  });

  it('a continuous bed masks the talker with overlap 1', () => {
    const scene = prepareListenerScene([talker('a', 60, [[0, 4]]), sound('bed', 55, WHOLE)], SCENE_SEC);
    expect(scene.talkers[0].noise).toEqual([{ index: 1, overlap: 1 }]);
    const alone = listenerMetricsAt(prepareListenerScene([talker('a', 60, [[0, 4]])], SCENE_SEC), pairAt).sti!;
    const out = listenerMetricsAt(scene, pairAt);
    const speech = bandLevelsAt1m(60, undefined);
    expect(out.sti).toBeCloseTo(stiFromMtf(NOISE_FREE_MTF, speech, bandLevelsAt1m(55, undefined))!, 9);
    expect(out.sti!).toBeLessThan(alone);
  });

  it('a turn-taking partner overlaps about 0 and does not mask', () => {
    const scene = prepareListenerScene([talker('a', 60, [[0, 5]]), talker('b', 60, [[5, 10]])], SCENE_SEC);
    expect(scene.talkers[0].noise[0].overlap).toBeCloseTo(0, 9);
    const alone = listenerMetricsAt(prepareListenerScene([talker('a', 60, [[0, 5]])], SCENE_SEC), pairAt).talkers[0].sti!;
    const out = listenerMetricsAt(scene, pairAt);
    expect(out.talkers.map((t) => t.sti)).toEqual([alone, alone]);
  });

  it('two talkers at one source share its pair; the receiver STI weights them by speaking time', () => {
    const asked: string[] = [];
    const at = (id: string) => { asked.push(id); return pairAt(id); };
    const scene = prepareListenerScene([talker('a', 60, [[0, 6]]), talker('b', 66, [[6, 8]])], SCENE_SEC);
    const out = listenerMetricsAt(scene, at);
    expect(new Set(asked)).toEqual(new Set(['s1']));
    expect(out.talkers.map((t) => t.sourceId)).toEqual(['s1', 's1']);
    const [a, b] = out.talkers;
    expect(out.sti).toBeCloseTo((a.sti! * 6 + b.sti! * 2) / 8, 9);
    expect(receiverSti([{ sti: 0.5, speakingSec: 1 }, { sti: null, speakingSec: 9 }])).toBe(0.5);
  });

  it('several lines of one card are one talker', () => {
    const scene = prepareListenerScene(
      [talker('l1', 60, [[0, 2]], { talkerKey: 'card:3' }), talker('l2', 60, [[4, 6]], { talkerKey: 'card:3' })],
      SCENE_SEC,
    );
    expect(scene.talkers).toHaveLength(1);
    expect(scene.talkers[0].speakingSec).toBe(4);
    expect(scene.talkers[0].noise).toEqual([]);
  });

  it('a band-limited pair gives no STI and no SPL, with the reason', () => {
    const limited: SpeechTransfer = {
      bands: BANDS,
      mtf: NOISE_FREE_MTF.map((row, k) => (k >= 5 ? null : row)),
      gain_db: BANDS.map((_, k) => (k >= 5 ? null : 0)),
    };
    const out = listenerMetricsAt(prepareListenerScene([talker('a', 60, WHOLE)], SCENE_SEC), () => limited);
    expect(out.sti).toBeNull();
    expect(out.stiReason).toBe('band-limited');
    expect(out.talkers[0].reason).toBe('band-limited');
    expect(out.spl).toBeNull();
    expect(out.splReason).toBe('band-limited');
  });

  it('an uploaded IR (no gains: unknown scale) gives no STI and no SPL', () => {
    const uploaded: SpeechTransfer = { bands: BANDS, mtf: NOISE_FREE_MTF };
    const out = listenerMetricsAt(prepareListenerScene([talker('a', 60, WHOLE)], SCENE_SEC), () => uploaded);
    expect([out.sti, out.stiReason, out.spl, out.splReason]).toEqual([null, 'unknown-scale', null, 'unknown-scale']);
  });

  it('has no STI without a talker', () => {
    const out = listenerMetricsAt(prepareListenerScene([sound('bed', 50, WHOLE)], SCENE_SEC), pairAt);
    expect([out.sti, out.stiReason]).toEqual([null, 'no-talker']);
  });

  it('keeps only the talkers at one source when asked (heatmap source filter)', () => {
    const scene = prepareListenerScene([talker('a', 60, WHOLE), talker('b', 60, WHOLE, { sourceId: 's2' })], SCENE_SEC);
    const out = listenerMetricsAt(scene, pairAt, { sourceId: 's2' });
    expect(out.talkers.map((t) => t.label)).toEqual(['b']);
    expect(out.spl).toBeCloseTo(60, 6); // the sounds at that source only
  });
});

describe('gathering the scene (category, mute, timeline)', () => {
  const timeline: SceneTimeline = { sceneSec: SCENE_SEC, timestamps: {}, iterationDurations: {}, bufferDurations: { a: 10, b: 10, c: 5 } };
  const cards: MetricSceneCard[] = [
    { category: 'speech', display_name: 'Anna' },
    { category: 'speech', display_name: 'Ben' },
    { category: 'speech', display_name: 'Cleo' },
  ];
  const sounds: MetricSceneSound[] = [
    { id: 'a', prompt_index: 0, category: 'speech' },
    { id: 'b', prompt_index: 1, category: 'speech' },
  ];
  const levelOf = () => 60;
  const sourceOf = { a: 's1', b: 's1', c: 's1' };

  it('a talker reclassified as background leaves the talkers and stays as noise', () => {
    const both = prepareListenerScene(metricSoundsOf(sounds, cards, new Set(), levelOf, sourceOf, timeline), SCENE_SEC);
    expect(both.talkers.map((t) => t.label)).toEqual(['Anna', 'Ben']);
    const bed = sounds.map((s) => (s.id === 'b' ? { ...s, category: 'background' } : s));
    const scene = prepareListenerScene(metricSoundsOf(bed, cards, new Set(), levelOf, sourceOf, timeline), SCENE_SEC);
    expect(scene.talkers.map((t) => t.label)).toEqual(['Anna']);
    expect(scene.sounds.map((s) => s.sound.id)).toEqual(['a', 'b']);
    expect(scene.talkers[0].noise).toEqual([{ index: 1, overlap: 1 }]);
  });

  it('a muted sound leaves both the talkers and the noise', () => {
    const silenced = silencedSoundIds(sounds, new Set(['b']), new Set(), null, {});
    const scene = prepareListenerScene(metricSoundsOf(sounds, cards, silenced, levelOf, sourceOf, timeline), SCENE_SEC);
    expect(scene.sounds.map((s) => s.sound.id)).toEqual(['a']);
    expect(scene.talkers[0].noise).toEqual([]);
  });

  it('only the selected variant of a prompt plays, but every line of a speech card does', () => {
    const variants: MetricSceneSound[] = [
      { id: 'v0', prompt_index: 4, copy_index: 0 },
      { id: 'v1', prompt_index: 4, copy_index: 1 },
      { id: 'line0', prompt_index: 20000 },
      { id: 'line1', prompt_index: 20001 },
    ];
    const silenced = silencedSoundIds(variants, new Set(), new Set(), null, { 4: 1 });
    expect([...silenced]).toEqual(['v0']);
  });

  it('reads the timeline: a sibling variant\'s schedule, authored times, the auto loop', () => {
    const tl: SceneTimeline = { sceneSec: SCENE_SEC, timestamps: { b: [2] }, iterationDurations: {}, bufferDurations: { a: 3, b2: 1, c: 2 } };
    const scene = [
      { id: 'a', prompt_index: 0, category: 'speech', timestamps: ['0:05'] },
      { id: 'b', prompt_index: 1, copy_index: 0, category: 'speech' },
      { id: 'b2', prompt_index: 1, copy_index: 1, category: 'speech' },
      { id: 'c', prompt_index: 2, category: 'background', interval_seconds: 3 },
    ];
    const out = metricSoundsOf(scene, cards, new Set(['b']), levelOf, sourceOf, tl);
    expect(out.map((s) => [s.id, s.intervals])).toEqual([
      ['a', [[5, 8]]],
      ['b2', [[2, 3]]], // b2 plays on its track's schedule (stored on b)
      ['c', [[0, 2], [5, 7]]],
    ]);
  });

  it('marks a global room tone and the speech cards as talkers by card', () => {
    const tone: MetricSceneCard = { category: 'background', global_playback: true };
    const out = metricSoundsOf(
      [{ id: 'l0', prompt_index: 10000, category: 'speech' }, { id: 't', prompt_index: 2, category: 'background' }],
      [cards[0], cards[1], tone], new Set(), levelOf, {}, timeline,
    );
    expect(out.map((s) => [s.id, s.talkerKey, s.isGlobal, s.label])).toEqual([
      ['l0', 'card:1', false, 'Ben'],
      ['t', null, true, 't'],
    ]);
  });
});

describe('levelForRoomTarget', () => {
  it('gives the level at 1 m whose mean SPL over the listeners is the target', () => {
    expect(levelForRoomTarget(35, [zeros()], undefined)).toBeCloseTo(35, 9);
    const r1 = BANDS.map(() => -10);
    const r2 = BANDS.map(() => -20);
    expect(levelForRoomTarget(35, [r1, r2], undefined)).toBeCloseTo(50, 9);
  });

  it('skips listeners without gains and gives null without any', () => {
    expect(levelForRoomTarget(35, [BANDS.map(() => -10), [0, 0, 0, 0, 0, null, null]], undefined)).toBeCloseTo(45, 9);
    expect(levelForRoomTarget(35, [], undefined)).toBeNull();
  });
});
