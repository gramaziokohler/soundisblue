/**
 * ElevenLabs Sound Effects Frontend Service
 *
 * Generates sound effects and returns a blob URL that can be used as an audio source — same pattern as
 * uploaded and library sounds. Two paths (`lib/audio/elevenlabsAudio.ts` chooses):
 * - a key typed in Advanced Settings → API Tokens (`setElevenLabsApiKey`): the browser calls ElevenLabs with the
 *   JS SDK, as it always did;
 * - otherwise the server's key, through `POST /api/elevenlabs/sound-effects` (members only), which sends the same
 *   request and answers the audio with its content type.
 * Neither: the error says to add a key in Settings or to ask the administrator.
 *
 * Duration defaults to unset (the model picks the optimal length from the
 * prompt). The caller decides when to send an explicit length — background beds
 * and short events omit it. Pass `loop: true` for seamless background/ambience
 * beds.
 *
 * Output is requested as raw PCM at AUDIO_SAMPLE_RATE (`pcm_<rate>`), which
 * arrives as interleaved stereo; it is downmixed to mono and wrapped in a WAV
 * header, so ElevenLabs sounds match the app's master rate losslessly. If the account's tier rejects PCM output, it
 * falls back to the default MP3 44.1 kHz, which the AudioContext resamples on decode. Both paths decode the answer
 * with `elevenLabsAudioBlob`.
 *
 * No key is built into the bundle: a NEXT_PUBLIC_ variable would hand it to every visitor.
 */

import { ElevenLabs, ElevenLabsClient, ElevenLabsError } from "@elevenlabs/elevenlabs-js";
import { DIRECT_PCM_CONTENT_TYPE, MP3_CONTENT_TYPE, elevenLabsAudioBlob } from "@/lib/audio/elevenlabsAudio";
import { apiService } from "@/services/api";
import { currentElevenLabsPath, elevenLabsAvailability, setUserKeySet } from "@/services/elevenlabsAvailability";
import {
  AUDIO_SAMPLE_RATE,
  DEFAULT_PROMPT_INFLUENCE,
  ELEVENLABS_DURATION_MAX,
  ELEVENLABS_DURATION_MIN,
  ELEVENLABS_FORMAT_REJECTED_STATUSES,
  ELEVENLABS_MODEL_ID,
  ELEVENLABS_UNAVAILABLE,
} from "@/utils/constants";

// ─── Types ───────────────────────────────────────────────────────────────────

export interface ElevenLabsGenerateOptions {
  /** Text description of the desired sound effect. */
  text: string;
  /**
   * Requested duration in seconds (0.5 – 30).
   * Pass undefined to let the model guess the optimal duration from the prompt
   * (ElevenLabs `duration_seconds: null`, the default).
   */
  durationSeconds?: number;
  /**
   * Create a sound effect that loops smoothly (seamless start/end point).
   * Supported by `eleven_text_to_sound_v2` and later (see ELEVENLABS_MODEL_ID).
   */
  loop?: boolean;
  /**
   * How strongly the prompt influences the generated output (0.0 – 1.0).
   * Default: 0.3
   */
  promptInfluence?: number;
}

// ─── Client (lazy-initialised so the module loads even without a key) ─────────

let _client: ElevenLabsClient | null = null;
let _runtimeApiKey: string | null = null;

/** Override API key at runtime (no restart required). */
export function setElevenLabsApiKey(key: string): void {
  _runtimeApiKey = key.trim() || null;
  _client = null; // force re-init on next use
  setUserKeySet(_runtimeApiKey !== null);
}

/** True if the user has typed a key in Settings. */
export function isElevenLabsKeySet(): boolean {
  return elevenLabsAvailability().userKeySet;
}

function getClient(): ElevenLabsClient {
  if (!_client) {
    const apiKey = _runtimeApiKey;
    if (!apiKey) throw new Error(ELEVENLABS_UNAVAILABLE);
    _client = new ElevenLabsClient({ apiKey });
  }
  return _client;
}

// ─── Core generation ─────────────────────────────────────────────────────────

/** Raw PCM at the master rate — a compile error here means ElevenLabs has no such PCM rate. */
const PCM_OUTPUT_FORMAT = `pcm_${AUDIO_SAMPLE_RATE}` as const;

async function readStreamBytes(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/** `duration_seconds` only within the accepted range; otherwise ElevenLabs guesses the optimal duration. */
function requestedDuration(durationSeconds: number | undefined): number | undefined {
  return durationSeconds !== undefined &&
    durationSeconds >= ELEVENLABS_DURATION_MIN &&
    durationSeconds <= ELEVENLABS_DURATION_MAX
    ? durationSeconds
    : undefined;
}

/** The browser calls ElevenLabs with the key typed in Settings. */
async function generateDirect(request: ElevenLabs.CreateSoundEffectRequest): Promise<Blob> {
  const client = getClient();
  try {
    // The SDK returns a Web ReadableStream<Uint8Array>
    const stream = await client.textToSoundEffects.convert({ ...request, outputFormat: PCM_OUTPUT_FORMAT });
    return elevenLabsAudioBlob(await readStreamBytes(stream as ReadableStream<Uint8Array>), DIRECT_PCM_CONTENT_TYPE);
  } catch (err) {
    if (!(err instanceof ElevenLabsError && err.statusCode !== undefined && ELEVENLABS_FORMAT_REJECTED_STATUSES.has(err.statusCode))) {
      throw err;
    }
    console.warn(`[ElevenLabs] ${PCM_OUTPUT_FORMAT} rejected (${err.statusCode}); falling back to default MP3`);
    const stream = await client.textToSoundEffects.convert(request);
    return elevenLabsAudioBlob(await readStreamBytes(stream as ReadableStream<Uint8Array>), MP3_CONTENT_TYPE);
  }
}

/** The server makes the sound with its own key: the same request, the audio comes back with its content type. */
async function generateOnServer(request: ElevenLabs.CreateSoundEffectRequest): Promise<Blob> {
  const { bytes, contentType } = await apiService.elevenLabsSoundEffect({
    text: request.text,
    model_id: ELEVENLABS_MODEL_ID,
    duration_seconds: request.durationSeconds ?? null,
    prompt_influence: request.promptInfluence ?? DEFAULT_PROMPT_INFLUENCE,
    loop: request.loop ?? false,
  });
  return elevenLabsAudioBlob(bytes, contentType);
}

/**
 * Generate a single sound effect via the ElevenLabs API.
 *
 * @returns A blob URL (`blob:…`) pointing to the audio data (WAV at
 *          AUDIO_SAMPLE_RATE, or MP3 when PCM output is rejected).
 *          The caller is responsible for revoking it with `URL.revokeObjectURL`
 *          when the sound is no longer needed.
 */
export async function generateSoundEffect(
  options: ElevenLabsGenerateOptions
): Promise<string> {
  const {
    text,
    durationSeconds,
    loop = false,
    promptInfluence = DEFAULT_PROMPT_INFLUENCE,
  } = options;

  // Typed against the SDK request: the SDK validates `modelId` against its own
  // enum before sending, so an id the installed SDK doesn't know throws locally
  // (no HTTP call). Typing the request makes that a compile error instead.
  const request: ElevenLabs.CreateSoundEffectRequest = {
    text,
    // Pinned explicitly — the API's implicit default may lag the latest model.
    modelId: ELEVENLABS_MODEL_ID,
    durationSeconds: requestedDuration(durationSeconds),
    loop,
    promptInfluence: promptInfluence,
  };

  const path = await currentElevenLabsPath();
  if (path === null) throw new Error(ELEVENLABS_UNAVAILABLE);
  const blob = path === 'direct' ? await generateDirect(request) : await generateOnServer(request);
  return URL.createObjectURL(blob);
}
