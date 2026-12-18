import { describe, expect, it } from 'vitest';
import { GRID_HEATMAP } from '@/utils/constants';
import { parseGridSpeech } from './grid-speech';

const BANDS = [125, 250, 500, 1000, 2000, 4000, 8000];
const MODULATION = [0.63, 0.8, 1, 1.25, 1.6, 2, 2.5, 3.15, 4, 5, 6.3, 8, 10, 12.5];
const SCALE = 254;
const MISSING = 255;

/** A file as the backend's grid_heatmap_store.write_speech writes it. */
function speechFile(sources: string[], points: number, values: number[], format: string = GRID_HEATMAP.SPEECH_FORMAT): ArrayBuffer {
  const header = new TextEncoder().encode(JSON.stringify({
    format, sources, points, bands: BANDS, modulation_frequencies: MODULATION,
    shape: [sources.length, points, BANDS.length, MODULATION.length],
    quantisation: { scale: SCALE, missing: MISSING },
  }));
  const out = new Uint8Array(4 + header.length + values.length);
  new DataView(out.buffer).setUint32(0, header.length, true);
  out.set(header, 4);
  out.set(values, 4 + header.length);
  return out.buffer;
}

describe('parseGridSpeech', () => {
  const per = BANDS.length * MODULATION.length;

  it('reads the header and scales the bytes back to the MTF, NaN where missing', () => {
    const values = Array.from({ length: 2 * 3 * per }, (_, i) => i % SCALE);
    values[per] = MISSING;                       // source 0, point 1, 125 Hz, 0.63 Hz
    const speech = parseGridSpeech(speechFile(['s1', 's2'], 3, values));
    expect(speech.sourceIds).toEqual(['s1', 's2']);
    expect(speech.points).toBe(3);
    expect(speech.bands).toEqual(BANDS);
    expect(speech.modulationFrequencies).toEqual(MODULATION);
    expect(speech.mtf).toHaveLength(2 * 3 * per);
    expect(speech.mtf[1]).toBeCloseTo(1 / SCALE, 6);
    expect(speech.mtf[SCALE - 1]).toBeCloseTo((SCALE - 1) / SCALE, 6);
    expect(Number.isNaN(speech.mtf[per])).toBe(true);
    expect(Number.isNaN(speech.mtf[per + 1])).toBe(false);
  });

  it('refuses another format or a truncated file', () => {
    const values = new Array<number>(per).fill(0);
    expect(() => parseGridSpeech(speechFile(['s1'], 1, values, 'other'))).toThrow();
    expect(() => parseGridSpeech(speechFile(['s1'], 1, values.slice(1)))).toThrow();
  });
});
