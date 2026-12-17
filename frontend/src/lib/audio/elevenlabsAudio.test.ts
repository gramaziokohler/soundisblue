import { describe, expect, it } from 'vitest';
import {
  DIRECT_PCM_CONTENT_TYPE,
  MP3_CONTENT_TYPE,
  chooseElevenLabsPath,
  elevenLabsAudioBlob,
} from '@/lib/audio/elevenlabsAudio';
import { AUDIO_SAMPLE_RATE } from '@/utils/constants';

const WAV_HEADER_BYTES = 44;
const SAMPLE_RATE_OFFSET = 24;
const CHANNELS_OFFSET = 22;

/** Interleaved int16 frames, little-endian. */
function pcm(frames: number[][]): Uint8Array {
  const out = new Uint8Array(frames.length * frames[0].length * 2);
  const view = new DataView(out.buffer);
  frames.flat().forEach((sample, i) => view.setInt16(i * 2, sample, true));
  return out;
}

async function header(blob: Blob): Promise<DataView> {
  return new DataView(await blob.arrayBuffer());
}

describe('chooseElevenLabsPath', () => {
  it('keeps the direct path when the user typed a key, server key or not', () => {
    expect(chooseElevenLabsPath(true, false)).toBe('direct');
    expect(chooseElevenLabsPath(true, true)).toBe('direct');
  });

  it('goes through the server when only it has a key', () => {
    expect(chooseElevenLabsPath(false, true)).toBe('server');
  });

  it('has no path without any key', () => {
    expect(chooseElevenLabsPath(false, false)).toBeNull();
  });
});

describe('elevenLabsAudioBlob', () => {
  it('turns the direct stereo PCM into a mono WAV at the master rate', async () => {
    const blob = elevenLabsAudioBlob(pcm([[100, 300], [-100, -300]]), DIRECT_PCM_CONTENT_TYPE);
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(WAV_HEADER_BYTES + 2 * 2);
    const view = await header(blob);
    expect(view.getUint16(CHANNELS_OFFSET, true)).toBe(1);
    expect(view.getUint32(SAMPLE_RATE_OFFSET, true)).toBe(AUDIO_SAMPLE_RATE);
    expect(view.getInt16(WAV_HEADER_BYTES, true)).toBe(200);
    expect(view.getInt16(WAV_HEADER_BYTES + 2, true)).toBe(-200);
  });

  it('reads the rate and channels a PCM answer names (44.1 kHz mono)', async () => {
    const blob = elevenLabsAudioBlob(pcm([[1], [2], [3]]), 'audio/pcm; rate=44100; channels=1');
    expect(blob.size).toBe(WAV_HEADER_BYTES + 3 * 2);
    expect((await header(blob)).getUint32(SAMPLE_RATE_OFFSET, true)).toBe(44100);
  });

  it('keeps a WAV of the server as it is', () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const blob = elevenLabsAudioBlob(bytes, 'audio/wav');
    expect(blob.type).toBe('audio/wav');
    expect(blob.size).toBe(bytes.byteLength);
  });

  it('keeps the MP3 fallback, whatever its parameters', () => {
    expect(elevenLabsAudioBlob(new Uint8Array([9, 9]), MP3_CONTENT_TYPE).type).toBe('audio/mpeg');
    expect(elevenLabsAudioBlob(new Uint8Array([9]), 'Audio/MPEG; charset=binary').type).toBe('audio/mpeg');
  });

  it('refuses an answer that is not audio', () => {
    expect(() => elevenLabsAudioBlob(new Uint8Array([1]), 'application/json')).toThrow(/unexpected audio type/);
    expect(() => elevenLabsAudioBlob(new Uint8Array([1]), '')).toThrow(/none/);
  });
});
