import { describe, expect, it } from 'vitest';
import { pairPaths } from './acoustic-paths';
import {
  ambisonicOrder,
  channelCount,
  effectiveEngineSettings,
  engineFormFields,
  engineSummaryRows,
  outputChoice,
  pickGeometricEngineSettings,
  resolveEngine,
  settingsForOutputChoice,
  temperatureForSoundSpeed,
  usesCompasAcoustics,
  type EngineCapabilities,
} from './geometric-engine';
import {
  defaultHybridSettings,
  estimateSchroederEyring,
  hybridFormFields,
  hybridRoomForRun,
  lastRunSchroederHz,
  lowFrequencyMeanAbsorption,
  mismatchWarning,
  planCrossover,
  restoreHybridSettings,
  schroederFrequency,
} from './hybrid';
import { HYBRID } from '@/utils/constants';
import type { AcousticPathsPayload } from '@/types/acousticPaths';
import type { HybridRunInfo } from '@/types/acoustics';

const payload = (): AcousticPathsPayload => ({
  speed_of_sound: 343, notes: [],
  sources: [{ id: 's1', position: [0, 0, 0] }, { id: 's2', position: [5, 0, 0] }],
  receivers: [{ id: 'r1', position: [2, 0, 0] }, { id: 'r2', position: [2, 3, 0] }],
  reflections: {
    max_order: 1,
    paths: [
      { s: 0, r: 0, order: 0, points: [0, 0, 0, 2, 0, 0], distance: 2, delay_ms: 5.8, level_db: -6 },
      { s: 0, r: 0, order: 1, points: [0, 0, 0, 1, 1, 0, 2, 0, 0], distance: 2.8, delay_ms: 8.2, level_db: -10 },
      { s: 1, r: 0, order: 0, points: [5, 0, 0, 2, 0, 0], distance: 3, delay_ms: 8.7, level_db: -9.5 },
      { s: 0, r: 1, order: 0, points: [0, 0, 0, 2, 3, 0], distance: 3.6, delay_ms: 10.5, level_db: -11 },
    ],
  },
  diffraction: {
    paths: [{ s: 0, r: 0, zone: 'shadow', order: 0, points: [0, 0, 0, 1, 0, 2, 2, 0, 0], distance: 4.5, delay_ms: 13, level_db: -20 }],
  },
});

describe('stored sound paths of an IR', () => {
  it('keeps the paths of the hovered pair only', () => {
    const pair = pairPaths(payload(), 's1', 'r1');
    expect(pair.reflections.map((p) => p.order)).toEqual([0, 1]);
    expect(pair.diffracted).toHaveLength(1);
    expect(pairPaths(payload(), 's2', 'r1').reflections).toHaveLength(1);
    expect(pairPaths(payload(), 's2', 'r1').diffracted).toEqual([]);
    expect(pairPaths(payload(), 's1', 'r2').reflections.map((p) => p.distance)).toEqual([3.6]);
  });

  it('has nothing for an unknown pair or a run without paths', () => {
    expect(pairPaths(payload(), 's1', 'gone')).toEqual({ reflections: [], diffracted: [] });
    expect(pairPaths(null, 's1', 'r1')).toEqual({ reflections: [], diffracted: [] });
    const noDiffraction = { ...payload(), diffraction: undefined };
    expect(pairPaths(noDiffraction, 's1', 'r1').diffracted).toEqual([]);
  });
});

const CAPS: EngineCapabilities = {
  default: 'compas_acoustics',
  engines: {
    compas_acoustics: { available: true, modes: ['mono', 'foa', 'hoa'], diffraction: ['off', 'udfa', 'btms'], tails: [], max_ambisonic_order: 3 },
    pyroomacoustics: { available: true, modes: ['mono', 'foa'], diffraction: ['off'], tails: [], max_ambisonic_order: 1 },
  },
};
const LEGACY_ONLY: EngineCapabilities = {
  default: 'pyroomacoustics',
  engines: { ...CAPS.engines, compas_acoustics: { ...CAPS.engines.compas_acoustics, available: false } },
};

describe('geometric engine settings', () => {
  it('resolves the engine a card runs on', () => {
    expect(resolveEngine({}, CAPS)).toBe('compas_acoustics');
    expect(resolveEngine({ engine: 'auto' }, LEGACY_ONLY)).toBe('pyroomacoustics');
    expect(resolveEngine({ engine: 'pyroomacoustics' }, CAPS)).toBe('pyroomacoustics');
    expect(usesCompasAcoustics({}, CAPS)).toBe(true);
    expect(usesCompasAcoustics({ engine: 'compas_acoustics' }, LEGACY_ONLY)).toBe(false); // not installed
    expect(usesCompasAcoustics({}, null)).toBe(true); // unknown backend: the run decides
  });

  it('gives the channel count of each mode', () => {
    expect(channelCount('mono', {})).toBe(1);
    expect(channelCount('foa', { ambisonic_order: 3 })).toBe(4);
    expect(channelCount('hoa', {})).toBe(9);
    expect(channelCount('hoa', { ambisonic_order: 3 })).toBe(16);
    expect(ambisonicOrder('hoa', { ambisonic_order: 7 })).toBe(3);
    expect(ambisonicOrder('hoa', { ambisonic_order: 1 })).toBe(2);
  });

  it('adjusts what the engine cannot run and says so', () => {
    const legacyEngine = effectiveEngineSettings({ simulation_mode: 'hoa', diffraction: 'udfa', engine: 'pyroomacoustics' }, CAPS);
    expect(legacyEngine.settings.simulation_mode).toBe('foa');
    expect(legacyEngine.settings.diffraction).toBe('off');
    expect(legacyEngine.changes).toHaveLength(2);
    const btmsMono = effectiveEngineSettings({ simulation_mode: 'mono', diffraction: 'btms' }, CAPS);
    expect(btmsMono.settings.diffraction).toBe('udfa');
    expect(effectiveEngineSettings({ simulation_mode: 'foa', diffraction: 'btms' }, CAPS).changes).toEqual([]);
  });

  it('maps removed reverb-tail values to Automatic', () => {
    expect(effectiveEngineSettings({ simulation_mode: 'foa', tail: 'legacy' }, CAPS).settings.tail).toBe('auto');
    expect(effectiveEngineSettings({ simulation_mode: 'foa', tail: 'ray_tracing' }, CAPS).settings.tail).toBe('auto');
  });

  it('runs the SH-moments tail at FOA only, the FDN reference at SOA / TOA', () => {
    const foa = effectiveEngineSettings({ simulation_mode: 'foa', tail: 'moments' }, CAPS);
    expect(foa.settings.tail).toBe('moments');
    expect(foa.changes).toEqual([]);
    for (const order of [2, 3]) {
      const hoa = effectiveEngineSettings({ simulation_mode: 'hoa', ambisonic_order: order, tail: 'moments' }, CAPS);
      expect(hoa.settings.tail).toBe('reference');
      expect(hoa.changes).toHaveLength(1);
    }
  });

  it('sends only what is set', () => {
    expect(engineFormFields({ simulation_mode: 'mono' })).toEqual({});
    expect(engineFormFields({
      simulation_mode: 'hoa', engine: 'auto', diffraction: 'udfa', ambisonic_order: 3, tail: 'eyring', n_slopes: 2,
      seed: 7, scattering_split: true, air_temperature: 18.5, air_humidity: 40, excluded_edges: [[0, 0, 0, 1, 0, 0]],
      ray_energy_threshold_db: 90,
    })).toEqual({
      diffraction: 'udfa', ambisonic_order: '3', tail: 'eyring', n_slopes: '2', seed: '7', scattering_split: 'true',
      ray_energy_threshold_db: '90',
      air_temperature: '18.5', air_humidity: '40', excluded_edges: '[[0,0,0,1,0,0]]',
    });
    // an order is only sent for HOA; a null temperature means "from the sound speed"
    expect(engineFormFields({ simulation_mode: 'foa', ambisonic_order: 3, air_temperature: null })).toEqual({});
    // humidity is part of the custom air group: without a custom temperature it is not sent
    expect(engineFormFields({ simulation_mode: 'mono', air_humidity: 80 })).toEqual({});
    expect(engineFormFields({ simulation_mode: 'mono', air_temperature: null, air_humidity: 80 })).toEqual({});
  });

  it('keeps only the engine fields when saving', () => {
    const picked = pickGeometricEngineSettings({ diffraction: 'udfa', air_temperature: null, max_order: 3, ray_energy_threshold_db: 100 } as never);
    expect(picked).toEqual({ diffraction: 'udfa', ray_energy_threshold_db: 100 });
    expect(pickGeometricEngineSettings(undefined)).toEqual({});
  });

  it('converts the sound speed like the backend', () => {
    expect(temperatureForSoundSpeed(343)).toBeCloseTo(19.6, 1);
    expect(temperatureForSoundSpeed(331.3)).toBeCloseTo(0, 6);
  });

  it('summarises only what differs from the defaults', () => {
    expect(engineSummaryRows({ simulation_mode: 'mono' })).toEqual([]);
    const rows = engineSummaryRows({ simulation_mode: 'foa', diffraction: 'udfa', tail: 'eyring', excluded_edges: [[0, 0, 0, 1, 0, 0]], seed: 7 });
    expect(rows.map((r) => r.label)).toEqual(['Edge Diffraction', 'Edges Switched Off', 'Reverb Tail', 'Seed']);
    // the tail only matters for ambisonic output
    expect(engineSummaryRows({ simulation_mode: 'mono', tail: 'eyring' })).toEqual([]);
  });
});

const info = (over: Partial<HybridRunInfo> = {}): HybridRunInfo => ({
  crossover_hz: 234, wave_fmax: 351, schroeder_hz: 234, rt60: 0.41, volume_m3: 30, mode: 'schroeder', factor: 1,
  limited_by: null, notes: [], median_overlap_mismatch_db: 1.2, level_match: false, ...over,
});

describe('hybrid crossover', () => {
  it('computes the Schroeder frequency', () => {
    expect(schroederFrequency(1, 100)).toBeCloseTo(200);
    expect(schroederFrequency(0.5, 200)).toBeCloseTo(100);
    expect(schroederFrequency(null, 100)).toBeNull();
    expect(schroederFrequency(1, 0)).toBeNull();
  });

  it('plans the crossover like the backend', () => {
    const s = defaultHybridSettings();
    expect(planCrossover(s, 200)).toEqual({ crossoverHz: 200, waveFmax: 200 * HYBRID.WAVE_FMAX_MARGIN, limited: false });
    expect(planCrossover({ ...s, crossover_factor: 2 }, 200)?.crossoverHz).toBe(400);
    expect(planCrossover(s, null)).toBeNull(); // unknown room: measured when it runs
    expect(planCrossover({ ...s, crossover_mode: 'manual', crossover_hz: 315 }, null)?.crossoverHz).toBe(315);
    // the wave band is always the crossover plus its headroom
    expect(planCrossover(s, 900)).toEqual({ crossoverHz: 900, waveFmax: 900 * HYBRID.WAVE_FMAX_MARGIN, limited: false });
    // a very large hall: the crossover floor, and the solver's own minimum band
    const hall = planCrossover(s, 20);
    expect(hall?.crossoverHz).toBe(HYBRID.CROSSOVER_HZ_MIN);
    expect(hall?.waveFmax).toBe(100);
    expect(hall?.limited).toBe(true);
  });

  it('builds the run form', () => {
    const fields = hybridFormFields({ ...defaultHybridSettings(), diffraction: 'udfa', engine: 'pyroomacoustics', ambisonic_order: 3 }, 343);
    expect(fields.crossover_mode).toBe('schroeder');
    expect(fields.crossover_hz).toBeUndefined(); // only for a manual crossover
    expect(fields.duration).toBeUndefined();     // from the room's decay
    expect(fields.diffraction).toBe('udfa');
    expect(fields.engine).toBeUndefined();       // always compas_acoustics
    expect(fields.ambisonic_order).toBeUndefined();
    expect(fields.sound_speed).toBe('343');
    expect(fields.precision).toBe('double');     // new cards: double precision
    const manual = hybridFormFields({ ...defaultHybridSettings(), crossover_mode: 'manual', crossover_hz: 150, duration: 0.8 }, 343);
    expect(manual.crossover_hz).toBe('150');
    expect(manual.duration).toBe('0.8');
  });

  it('sends the room the Schroeder crossover is planned with, so both parts start at once', () => {
    const room = { rt60: 0.5, volume: 120, source: 'Eyring estimate of the acoustic region' };
    const fields = hybridFormFields(defaultHybridSettings(), 343, room);
    expect([fields.room_rt60, fields.room_volume, fields.room_estimate_source]).toEqual(['0.5', '120', room.source]);
    const manual = hybridFormFields({ ...defaultHybridSettings(), crossover_mode: 'manual', crossover_hz: 150 }, 343, room);
    expect(manual.room_rt60).toBeUndefined(); // a manual crossover needs no room

    const estimate = { schroederHz: 129, rt60: 0.5, volume: 120 };
    expect(hybridRoomForRun(null, estimate)).toEqual(room);
    expect(hybridRoomForRun(null, null)).toBeNull();
    const ran = info({ rt60: 0.5, measured_rt60: 0.62, measured_schroeder_hz: 160 });
    expect(hybridRoomForRun(ran, estimate)).toEqual({ rt60: 0.62, volume: 30, source: "the last run's room (measured)" });
    expect(lastRunSchroederHz(ran)).toBe(160);
    expect(lastRunSchroederHz(info())).toBe(234); // runs from before the measurement was reported
  });

  it('restores saved settings, defaulting what is missing or out of range', () => {
    expect(restoreHybridSettings(undefined)).toEqual(defaultHybridSettings());
    const restored = restoreHybridSettings({
      simulation_mode: 'hoa', crossover_mode: 'manual', crossover_hz: 99999, crossover_factor: -3, duration: 0.6,
      diffraction: 'udfa', excluded_edges: [[0, 0, 0, 1, 0, 0]],
    });
    expect(restored.simulation_mode).toBe('mono'); // the hybrid has no HOA
    expect(restored.precision).toBe('double');     // saved before the setting existed: ran in double
    expect(restoreHybridSettings({ precision: 'single' }).precision).toBe('single');
    expect(restored.crossover_mode).toBe('manual');
    expect(restored.crossover_hz).toBe(HYBRID.CROSSOVER_HZ_MAX);
    expect(restored.crossover_factor).toBe(HYBRID.CROSSOVER_FACTOR_MIN);
    expect(restored.duration).toBe(0.6);
    expect(restored.diffraction).toBe('udfa');
    expect(restored.excluded_edges).toEqual([[0, 0, 0, 1, 0, 0]]);
  });

  it('estimates the Schroeder frequency with Eyring from the box and the materials', () => {
    // 10 × 5 × 3 m box: V = 150 m³, S = 190 m², ᾱ = 0.2 → T60 = 0.161·150 / (190·0.223) ≈ 0.57 s
    const est = estimateSchroederEyring({ min: [0, 0, 0], max: [10, 5, 3] }, 0.2);
    expect(est?.volume).toBe(150);
    expect(est?.rt60).toBeCloseTo(0.57, 2);
    expect(est?.schroederHz).toBeCloseTo(2000 * Math.sqrt(est!.rt60 / 150));
    expect(estimateSchroederEyring(null, 0.2)).toBeNull();
    expect(estimateSchroederEyring({ min: [0, 0, 0], max: [1, 0, 1] }, 0.2)).toBeNull();
    const materials = [
      { id: 'a', absorption: 0.5, coeffs: [0.1, 0.3, 0.5, 0.9], center_freqs: [125, 250, 500, 1000] },
      { id: 'b', absorption: 0.4 },
    ];
    expect(lowFrequencyMeanAbsorption(['a', 'b'], materials)).toBeCloseTo((0.3 + 0.4) / 2);
    expect(lowFrequencyMeanAbsorption([], materials)).toBe(HYBRID.ESTIMATE_MEAN_ABSORPTION);
  });

  it('warns when the two parts disagree at the join', () => {
    expect(mismatchWarning(info())).toBeNull();
    expect(mismatchWarning(null)).toBeNull();
    expect(mismatchWarning(info({ median_overlap_mismatch_db: 6.3 }))).toContain('6.3 dB louder');
    expect(mismatchWarning(info({ median_overlap_mismatch_db: -5 }))).toContain('quieter');
    expect(mismatchWarning(info({ median_overlap_mismatch_db: 6.3, level_match: true }))).toBeNull();
  });
});

describe('per-band metrics', () => {
  it('averages the pairs band by band and flags short decays', async () => {
    const { aggregateBandMetrics, formatBandFrequency } = await import('./band-metrics');
    const bands = (t30: Array<number | null>, ok: boolean[]) => ({
      acoustic_parameters_bands: { T30: t30, D50: [50, 60], reliability: { freqs: [500, 1000], T30_reliable: ok } },
    });
    const out = aggregateBandMetrics([bands([1.0, 2.0], [true, true]), bands([2.0, null], [true, false]), {}]);
    expect(out?.frequencies).toEqual([500, 1000]);
    expect(out?.values.T30).toEqual([1.5, 2.0]);   // a pair without a value does not vote
    expect(out?.values.D50).toEqual([50, 60]);
    expect(out?.values.STI).toEqual([null, null]);
    expect(out?.unreliableT30).toEqual([false, true]);
    expect(out?.pairs).toBe(2);
    expect(aggregateBandMetrics([{}, { acoustic_parameters_bands: null }])).toBeNull();
    expect(aggregateBandMetrics(undefined)).toBeNull();
    expect(formatBandFrequency(500)).toBe('500');
    expect(formatBandFrequency(2000)).toBe('2k');
  });

  it('reads the single numbers off the 500 Hz and 1 kHz bands, keeping STI as measured', async () => {
    const { averageBandMetrics, withBandHeadline } = await import('./band-metrics');
    const bands = averageBandMetrics([
      { frequency_bands: [250, 500, 1000], T30: [3, 1.0, 2.0], D50: [10, 40, 60], EDT: [1, null, 1.5] },
      { frequency_bands: [250, 500, 1000], T30: [3, 2.0, 3.0], D50: [10, 50, 70], EDT: [1, null, 1.5] },
    ]);
    const measured = { t30: 9, edt: 0.7, c50: 1, c80: 2, d50: 0.1, sti: 0.6, t30Reliable: false };
    const out = withBandHeadline(measured, bands);
    expect(out?.t30).toBe(2.0);              // mean of the pairs' 500 Hz and 1 kHz columns
    expect(out?.d50).toBeCloseTo(0.55);      // % → 0-1
    expect(out?.edt).toBe(0.7);              // 500 Hz missing: kept as measured
    expect(out?.c50).toBe(1);                // no band values: kept
    expect(out?.sti).toBe(0.6);
    expect(out?.t30Reliable).toBe(false);
    expect(withBandHeadline(measured, null)).toBe(measured);
  });
});

describe('SOA / TOA output choices', () => {
  it('maps each choice to the hoa mode and its order', () => {
    expect(settingsForOutputChoice('soa')).toEqual({ simulation_mode: 'hoa', ambisonic_order: 2 });
    expect(settingsForOutputChoice('toa')).toEqual({ simulation_mode: 'hoa', ambisonic_order: 3 });
    expect(settingsForOutputChoice('foa')).toEqual({ simulation_mode: 'foa', ambisonic_order: undefined });
  });

  it('reads the choice back from the settings (an hoa card without an order is SOA)', () => {
    expect(outputChoice('hoa', { ambisonic_order: 3 })).toBe('toa');
    expect(outputChoice('hoa', { ambisonic_order: 2 })).toBe('soa');
    expect(outputChoice('hoa', {})).toBe('soa');
    expect(outputChoice('mono', { ambisonic_order: 3 })).toBe('mono');
  });

  it('sends the chosen order to the backend', () => {
    expect(engineFormFields({ ...settingsForOutputChoice('toa') }).ambisonic_order).toBe('3');
    expect(channelCount('hoa', { ...settingsForOutputChoice('toa') })).toBe(16);
  });
});
