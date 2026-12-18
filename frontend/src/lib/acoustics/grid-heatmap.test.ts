import { describe, expect, it } from 'vitest';
import { GRID_HEATMAP, SPEECH_METRICS } from '@/utils/constants';
import { gridAverageMetrics, gridHeatmapsOf, gridHeatmapValues, isPendingGridPoint, soundsAtSources, valueRange, withPointPaths } from './grid-heatmap';
import { bandLevelsAt1m, prepareListenerScene, stiFromMtf, type MetricSound } from './speech-metrics';
import type { GridHeatmapWithSpeech, GridPointParameters } from '@/types/gridHeatmap';
import type { AcousticPathsPayload } from '@/types/acousticPaths';

function point(spl: number, t30: number, c50: number): GridPointParameters {
  const rows = (v: number) => [v, v + 1];
  return {
    bands: { spl: rows(spl), t30: rows(t30), edt: rows(t30), c50: rows(c50) },
    single: { spl, t30, edt: t30, c50 },
  };
}

const DOC: GridHeatmapWithSpeech = {
  grid_id: 'grid-listener-a',
  bands: [500, 1000],
  parameters: ['spl', 't30', 'edt', 'c50'],
  point_index: [0, 1, 2],
  points: [[0, 0, 1], [1, 0, 1], [9, 9, 9]],
  inside: [true, true, false],
  sources: [
    { id: 's1', position: [0, 0, 1], points: [point(-10, 0.8, 6), point(-16, 0.9, 4), null] },
    { id: 's2', position: [1, 0, 1], points: [point(-16, 0.7, 5), point(-10, 0.6, 7), null] },
  ],
  all: [point(-9, 0.75, 5.5), point(-9, 0.7, 6), null],
  speech: null,
};

// ── a document with every octave band and its speech transfer (the live SPL and STI need all seven) ──
const BANDS = [...SPEECH_METRICS.BANDS_HZ];
const MODULATIONS = SPEECH_METRICS.MODULATION_FREQUENCY_COUNT;
const MTF_VALUE = 0.75;
/** A point whose band gain re 1 m is `gain` dB in every band. */
function gainPoint(gain: number): GridPointParameters {
  const rows = BANDS.map(() => gain);
  return { bands: { spl: rows, t30: rows, edt: rows, c50: rows }, single: { spl: gain, t30: 1, edt: 1, c50: 0 } };
}
const SOURCES = 2;
const POINTS = 3;
const mtf = new Float32Array(SOURCES * POINTS * BANDS.length * MODULATIONS).fill(MTF_VALUE);
mtf.fill(Number.NaN, (2 * BANDS.length) * MODULATIONS, POINTS * BANDS.length * MODULATIONS); // s1, outside point
const SPEECH_DOC: GridHeatmapWithSpeech = {
  grid_id: 'grid-listener-b',
  bands: BANDS,
  parameters: ['spl', 't30', 'edt', 'c50'],
  point_index: [0, 1, 2],
  points: [[0, 0, 1], [1, 0, 1], [9, 9, 9]],
  inside: [true, true, false],
  sources: [
    { id: 's1', position: [0, 0, 1], points: [gainPoint(0), gainPoint(-10), null] },
    { id: 's2', position: [1, 0, 1], points: [gainPoint(-20), gainPoint(-20), null] },
  ],
  all: [gainPoint(0), gainPoint(-10), null],
  speech: {
    sourceIds: ['s1', 's2'],
    points: POINTS,
    bands: BANDS,
    modulationFrequencies: Array.from({ length: MODULATIONS }, (_, i) => i),
    mtf,
  },
};
const sound = (id: string, levelDbA: number, sourceId: string, talker = false): MetricSound => ({
  id, levelDbA, octaveDb: undefined, sourceId, isGlobal: false, talkerKey: talker ? `card:${id}` : null, label: id, intervals: [[0, 10]],
});
const sceneOf = (...sounds: MetricSound[]) => prepareListenerScene(sounds, 10);

describe('grid heatmap values', () => {
  it('SPL is the scene\'s dB(A): 0 dB of gain at 1 m keeps a sound at its level (no +8.5 dB of seven bands)', () => {
    const v = gridHeatmapValues(SPEECH_DOC, 'spl', GRID_HEATMAP.BROADBAND, GRID_HEATMAP.ALL_SOURCES, sceneOf(sound('a', 60, 's1')));
    expect(v[0]).toBeCloseTo(60, 6);
    expect(v[1]).toBeCloseTo(50, 6);
    expect(v[2]).toBeNull();
  });

  it('SPL of one band is its A-weighted part; one source keeps the sounds at it', () => {
    const scene = sceneOf(sound('a', 60, 's1'), sound('b', 70, 's2'));
    const k = 2;
    const expected = bandLevelsAt1m(60, undefined)[k] + SPEECH_METRICS.A_WEIGHTING_DB[k];
    const all = gridHeatmapValues(SPEECH_DOC, 'spl', k, GRID_HEATMAP.ALL_SOURCES, scene);
    expect(all[0]).toBeCloseTo(10 * Math.log10(10 ** (expected / 10) + 10 ** ((expected - 10) / 10)), 6);
    expect(gridHeatmapValues(SPEECH_DOC, 'spl', GRID_HEATMAP.BROADBAND, 's2', scene)[0]).toBeCloseTo(50, 6);
  });

  it('STI per point from the speech transfer; none without it (an older run) or without sounds', () => {
    const scene = sceneOf(sound('a', 60, 's1', true));
    const v = gridHeatmapValues(SPEECH_DOC, 'sti', GRID_HEATMAP.BROADBAND, GRID_HEATMAP.ALL_SOURCES, scene);
    const rows = BANDS.map(() => Array.from({ length: MODULATIONS }, () => MTF_VALUE));
    expect(v[0]).toBeCloseTo(stiFromMtf(rows, bandLevelsAt1m(60, undefined), null)!, 6);
    expect(v[1]).toBeCloseTo(stiFromMtf(rows, bandLevelsAt1m(50, undefined), null)!, 6);
    expect(v[2]).toBeNull();
    expect(gridHeatmapValues({ ...SPEECH_DOC, speech: null }, 'sti', GRID_HEATMAP.BROADBAND, GRID_HEATMAP.ALL_SOURCES, scene))
      .toEqual([null, null, null]);
    expect(gridHeatmapValues(SPEECH_DOC, 'spl', GRID_HEATMAP.BROADBAND, GRID_HEATMAP.ALL_SOURCES, null)).toEqual([null, null, null]);
  });

  it('reads one source, a band, and the run combination for the other parameters', () => {
    expect(gridHeatmapValues(DOC, 't30', 1, 's2', null)).toEqual([1.7, 1.6, null]);
    expect(gridHeatmapValues(DOC, 't30', GRID_HEATMAP.BROADBAND, GRID_HEATMAP.ALL_SOURCES, null)).toEqual([0.75, 0.7, null]);
    expect(gridHeatmapValues(DOC, 'c50', GRID_HEATMAP.BROADBAND, 's1', null)[0]).toBeCloseTo(6, 6);
  });

  it('gives the range of the finite values', () => {
    expect(valueRange([null, 2, -1, null])).toEqual({ min: -1, max: 2 });
    expect(valueRange([null])).toBeNull();
  });

  it('averages the run over the points inside the room', () => {
    const m = gridAverageMetrics([DOC]);
    expect(m?.params.t30).toBeCloseTo(0.725, 9);
    expect(m?.params.c50).toBeCloseTo(5.75, 9);
    expect(m?.bands.values.T30).toEqual([0.725, 1.725]);
    expect(m?.bands.pairs).toBe(2);
    expect(gridAverageMetrics([])).toBeNull();
  });

  it('loads a document of an older run that still holds G, T20, C80 and D50', () => {
    const old = {
      ...DOC,
      parameters: ['spl', 'g', 't30', 't20', 'edt', 'c50', 'c80', 'd50'],
      all: DOC.all.map((p) => p && {
        bands: { ...p.bands, g: [1, 2], t20: [1, 2], c80: [2, 2], d50: [60, 60] },
        single: { ...p.single, g: 1, t20: 1, c80: 2, d50: 0.6 },
      }),
    } as unknown as GridHeatmapWithSpeech;
    expect(gridHeatmapValues(old, 't30', GRID_HEATMAP.BROADBAND, GRID_HEATMAP.ALL_SOURCES, null)).toEqual([0.75, 0.7, null]);
    expect(gridAverageMetrics([old])?.params.t30).toBeCloseTo(0.725, 9);
  });

  it('keeps the heard IRs only for an on-demand grid point without IRs yet', () => {
    const grids = { card: ['grid-listener-a'] };
    expect(isPendingGridPoint('grid-listener-a-3', grids, {})).toBe(true);
    expect(isPendingGridPoint('grid-listener-a-3', grids, { s1: { 'grid-listener-a-3': { id: 'ir' } as never } })).toBe(false);
    expect(isPendingGridPoint('grid-listener-b-3', grids, {})).toBe(false);
    expect(isPendingGridPoint('listener-1', grids, {})).toBe(false);
  });

  it('gives each simulated source the scene sounds at its position, whatever scene ran it', () => {
    const sources = { 'pos_1_0_1': [1, 0, 1], 'pos_5_0_1~dabc': [5, 0, 1] };
    const sounds = [
      { id: 'other-scene', position: [1.2, 0, 1] },   // near the omni source
      { id: 'voice', position: [5, 0.1, 1] },         // only a directional row there: inherited
      { id: 'far', position: [20, 0, 1] },             // no source nearby
    ];
    expect(soundsAtSources(sources, sounds)).toEqual({ 'pos_1_0_1': ['other-scene'], 'pos_5_0_1~dabc': ['voice'] });
  });

  it('reads the grids of a job result', () => {
    expect(gridHeatmapsOf({ grid_heatmaps: [{ grid_id: 'g' }] })).toHaveLength(1);
    expect(gridHeatmapsOf({ ir_files: [] })).toEqual([]);
    expect(gridHeatmapsOf(null)).toEqual([]);
  });
});

describe('a point\'s sound paths', () => {
  const run: AcousticPathsPayload = {
    speed_of_sound: 343, notes: [],
    sources: [{ id: 's1', position: [0, 0, 1] }],
    receivers: [{ id: 'listener', position: [2, 0, 1] }],
    reflections: { max_order: 1, paths: [{ s: 0, r: 0, order: 0, points: [], distance: 2, delay_ms: 5, level_db: 0 }] },
  };
  const own: AcousticPathsPayload = {
    speed_of_sound: 343, notes: [],
    sources: [{ id: 's2', position: [1, 0, 1] }, { id: 's1', position: [0, 0, 1] }],
    receivers: [{ id: 'grid-listener-a-0', position: [0, 0, 1] }],
    reflections: { max_order: 2, paths: [{ s: 1, r: 0, order: 2, points: [], distance: 9, delay_ms: 26, level_db: -9 }] },
  };

  it('joins the run\'s, matching sources by id and appending the point', () => {
    const merged = withPointPaths(run, own);
    expect(merged?.sources.map((s) => s.id)).toEqual(['s1', 's2']);
    expect(merged?.receivers.map((r) => r.id)).toEqual(['listener', 'grid-listener-a-0']);
    expect(merged?.reflections?.max_order).toBe(2);
    expect(merged?.reflections?.paths[1]).toMatchObject({ s: 0, r: 1, order: 2 });
  });

  it('keeps either side alone', () => {
    expect(withPointPaths(run, null)).toBe(run);
    expect(withPointPaths(null, own)).toBe(own);
  });
});
