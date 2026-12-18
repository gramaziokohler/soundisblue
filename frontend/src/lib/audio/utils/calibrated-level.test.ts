import { describe, expect, it } from 'vitest';
import {
  backendSoundLevelDbA,
  clampLevelDbA,
  dbAToLegacyDbfs,
  defaultLevelDbA,
  legacyDbfsToDbA,
  legacySoundVolumesToDbA,
  levelResolver,
  parseLevelDbA,
  playbackGain,
  playbackGainDb,
  soundUrlsWithoutProfile,
} from './calibrated-level';
import { LEVEL_DBA, SOURCE_LEVEL } from '@/utils/constants';

const dbToLinear = (db: number) => 10 ** (db / 20);

describe('playbackGain', () => {
  it('equals the old dBFS fader gain for a migrated sound (no A correction)', () => {
    // An old sound at -12 dBFS on a -18 dBFS base played 6 dB over the file.
    expect(playbackGain(legacyDbfsToDbA(-12), -18)).toBeCloseTo(dbToLinear(6), 9);
    expect(playbackGainDb(legacyDbfsToDbA(-12), -18)).toBeCloseTo(6, 9);
  });

  it('is unity for a sound at the file calibration level', () => {
    expect(playbackGain(SOURCE_LEVEL.SPL_AT_0_DBFS - 18, -18)).toBeCloseTo(1, 9);
  });

  it('removes the A-weighted correction of the file', () => {
    expect(playbackGainDb(60, -18, 3)).toBeCloseTo(60 - 98 + 18 - 3, 9);
    expect(playbackGain(60, -18, 3)).toBeCloseTo(dbToLinear(-23), 9);
  });

  it('lets a sound go up to MAX_GAIN_OVER_BASE_DB over the base, and never below 0', () => {
    expect(playbackGain(LEVEL_DBA.MAX + 40, -18)).toBeCloseTo(dbToLinear(LEVEL_DBA.MAX_GAIN_OVER_BASE_DB), 9);
    expect(playbackGain(98 - 18 + 25, -18)).toBeCloseTo(dbToLinear(25), 9);
    expect(playbackGain(-500, -18)).toBeGreaterThanOrEqual(0);
  });
});

describe('legacy conversion', () => {
  it('maps dBFS to dB(A) at 1 m with the 98 dB anchor and back', () => {
    expect(legacyDbfsToDbA(-18)).toBe(80);
    expect(dbAToLegacyDbfs(80)).toBe(-18);
    expect(dbAToLegacyDbfs(legacyDbfsToDbA(-37.5))).toBeCloseTo(-37.5, 12);
  });

  it('converts a persisted map of dBFS faders to dB(A), dropping non-numbers', () => {
    expect(legacySoundVolumesToDbA({ a: -18, b: -6 })).toEqual({ a: 80, b: 92 });
    expect(legacySoundVolumesToDbA({ a: 'x', b: -20 })).toEqual({ b: 78 });
    expect(legacySoundVolumesToDbA(null)).toEqual({});
  });

  it('reads a backend sound: level_dba first, else the legacy volume_dbfs', () => {
    expect(backendSoundLevelDbA({ level_dba: 62, volume_dbfs: -40 })).toBe(62);
    expect(backendSoundLevelDbA({ volume_dbfs: -30 })).toBe(68);
    expect(backendSoundLevelDbA({})).toBeUndefined();
  });
});

describe('clamp and defaults per category', () => {
  it('clamps to the category band, else to the global range', () => {
    expect(clampLevelDbA(95, 'speech')).toBe(LEVEL_DBA.CLAMP.speech[1]);
    expect(clampLevelDbA(10, 'background')).toBe(LEVEL_DBA.CLAMP.background[0]);
    expect(clampLevelDbA(100, 'Sound Event')).toBe(100);
    expect(clampLevelDbA(200, undefined)).toBe(LEVEL_DBA.MAX);
    expect(clampLevelDbA(0, 'unknown')).toBe(LEVEL_DBA.MIN);
  });

  it('gives the category default, sound events for anything else', () => {
    expect(defaultLevelDbA('speech')).toBe(LEVEL_DBA.DEFAULTS.speech);
    expect(defaultLevelDbA('background_sound')).toBe(LEVEL_DBA.DEFAULTS.background);
    expect(defaultLevelDbA(undefined)).toBe(LEVEL_DBA.DEFAULTS.sound_event);
  });
});

describe('parseLevelDbA', () => {
  it('reads legacy dBFS strings with the anchor', () => {
    expect(parseLevelDbA('-18 dBFS', 'sound_event')).toBe(80);
    expect(parseLevelDbA('-30', 'sound_event')).toBe(68);
  });

  it('reads dB(A) and positive dB as dB(A) at 1 m', () => {
    expect(parseLevelDbA('62 dB(A)', 'speech')).toBe(62);
    expect(parseLevelDbA('70 dB', 'sound_event')).toBe(70);
    expect(parseLevelDbA('62.5 dBA', 'speech')).toBe(62.5);
  });

  it('clamps to the category band and returns undefined without a number', () => {
    expect(parseLevelDbA('95 dB(A)', 'speech')).toBe(LEVEL_DBA.CLAMP.speech[1]);
    expect(parseLevelDbA('-2 dBFS', 'background')).toBe(LEVEL_DBA.CLAMP.background[1]);
    expect(parseLevelDbA('', 'speech')).toBeUndefined();
    expect(parseLevelDbA(undefined, 'speech')).toBeUndefined();
    expect(parseLevelDbA('loud', 'speech')).toBeUndefined();
  });
});

describe('levelResolver', () => {
  const sounds = [
    { id: 'a0', prompt_index: 0, level_dba: 60 },
    { id: 'a1', prompt_index: 0, level_dba: 61 },
    { id: 'b0', prompt_index: 1 },
  ];

  it('takes the fader, then the prompt fader of a sibling, then the sound level, then the fallback', () => {
    const levelOf = levelResolver(sounds, { a0: 70 }, 80);
    expect(levelOf('a0')).toBe(70);
    expect(levelOf('a1')).toBe(70);
    expect(levelOf('b0')).toBe(80);
    expect(levelOf('gone')).toBeUndefined();
    expect(levelResolver(sounds, {}, 80)('a1')).toBe(61);
  });

  it('adds the group fader of the sound prompt (a relative dB offset) to its level', () => {
    const offsetOf = (promptIndex: number | undefined) => (promptIndex === 0 ? -6 : 0);
    const levelOf = levelResolver(sounds, { a0: 70 }, 80, offsetOf);
    expect(levelOf('a0')).toBe(64);
    expect(levelOf('a1')).toBe(64);
    expect(levelOf('b0')).toBe(80);
    expect(levelOf('gone')).toBeUndefined();
  });
});

describe('soundUrlsWithoutProfile', () => {
  const profile = { a_correction_db: -1, octave_db: [] };

  it('lists each served file once, without the measured, pending, local or already asked ones', () => {
    const urls = soundUrlsWithoutProfile(
      [
        { url: '/static/sounds/generated/s/a.wav' },
        { url: '/static/sounds/generated/s/a.wav' },
        { url: '/static/sounds/generated/s/b.wav', level_profile: profile },
        { url: '/static/sounds/generated/s/c.wav', isPending: true },
        { url: 'blob:http://localhost/x' },
        { url: '' },
        { url: '/project-files/s/p/audio/d.wav' },
        { url: '/static/sounds/generated/s/e.wav' },
      ],
      new Set(['/static/sounds/generated/s/e.wav']),
    );
    expect(urls).toEqual(['/static/sounds/generated/s/a.wav', '/project-files/s/p/audio/d.wav']);
  });
});
