/**
 * ElevenLabs sounds, whichever way they are made: the choice between the user's own key (the browser calls
 * ElevenLabs) and the server's key (`POST /api/elevenlabs/sound-effects`), and the one decoding of what comes back,
 * by its content type. No SDK here, so the choice and the decoding are tested without it.
 */

import { pcm16ToWavBlob } from '@/lib/audio/utils/wav-encode';
import { AUDIO_SAMPLE_RATE, ELEVENLABS_PCM_CHANNELS } from '@/utils/constants';

/** `direct`: the key typed in Settings; `server`: the server's key; null: neither, so nothing can be made. */
export type ElevenLabsPath = 'direct' | 'server' | null;

/** A key typed in Settings keeps today's direct path; the server's key serves everyone who typed none. */
export function chooseElevenLabsPath(userKeySet: boolean, serverKeySet: boolean): ElevenLabsPath {
  if (userKeySet) return 'direct';
  return serverKeySet ? 'server' : null;
}

/** Content type of the raw PCM the browser asks ElevenLabs for (interleaved stereo int16 at the master rate). */
export const DIRECT_PCM_CONTENT_TYPE = `audio/pcm;rate=${AUDIO_SAMPLE_RATE};channels=${ELEVENLABS_PCM_CHANNELS}`;
export const MP3_CONTENT_TYPE = 'audio/mpeg';

const WAV_TYPES: readonly string[] = ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave'];
const MP3_TYPES: readonly string[] = [MP3_CONTENT_TYPE, 'audio/mp3'];
const PCM_TYPES: readonly string[] = ['audio/pcm', 'audio/l16'];

/** Average interleaved int16 PCM channels into mono int16 (little-endian): the app only uses mono. */
function downmixPcm16ToMono(pcm: Uint8Array, channels: number): Uint8Array {
  if (channels <= 1) return pcm;
  const src = new DataView(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  const frames = Math.floor(pcm.byteLength / (2 * channels));
  const out = new Uint8Array(frames * 2);
  const dst = new DataView(out.buffer);
  for (let f = 0; f < frames; f++) {
    let sum = 0;
    for (let c = 0; c < channels; c++) sum += src.getInt16((f * channels + c) * 2, true);
    dst.setInt16(f * 2, Math.round(sum / channels), true);
  }
  return out;
}

/** A positive whole number parameter of a content type (`rate=48000`), or the fallback. */
function intParam(params: Map<string, string>, name: string, fallback: number): number {
  const value = Number(params.get(name));
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * The playable audio of an ElevenLabs answer: raw PCM (`audio/pcm`, its `rate` and `channels` parameters, else the
 * direct request's) becomes a mono WAV; a WAV or an MP3 is kept as it is. Throws on any other type.
 */
export function elevenLabsAudioBlob(bytes: Uint8Array, contentType: string): Blob {
  const [rawType, ...rawParams] = contentType.split(';');
  const type = rawType.trim().toLowerCase();
  const params = new Map(
    rawParams.map((p) => {
      const [key, value = ''] = p.split('=');
      return [key.trim().toLowerCase(), value.trim()] as const;
    }),
  );
  if (PCM_TYPES.includes(type)) {
    const channels = intParam(params, 'channels', ELEVENLABS_PCM_CHANNELS);
    const rate = intParam(params, 'rate', AUDIO_SAMPLE_RATE);
    return pcm16ToWavBlob(downmixPcm16ToMono(bytes, channels), rate);
  }
  if (WAV_TYPES.includes(type)) return new Blob([bytes as BlobPart], { type: 'audio/wav' });
  if (MP3_TYPES.includes(type)) return new Blob([bytes as BlobPart], { type: MP3_CONTENT_TYPE });
  throw new Error(`ElevenLabs answered an unexpected audio type (${type || 'none'})`);
}
