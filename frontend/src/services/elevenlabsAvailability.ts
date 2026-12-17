/**
 * Whether ElevenLabs can make sounds here: a key typed in Settings (this browser), or the server's key
 * (`GET /api/tokens` → `elevenlabs_api_key_set`). Module state with subscribers, read by
 * `hooks/useElevenLabsAvailable.ts` and by the generation in `services/elevenlabs.ts`. No SDK import.
 */

import { chooseElevenLabsPath, type ElevenLabsPath } from '@/lib/audio/elevenlabsAudio';
import { apiService } from '@/services/api';
import { isGuestActive } from '@/store/guestStore';

interface Availability {
  userKeySet: boolean;
  /** Null until the server was asked. */
  serverKeySet: boolean | null;
}

let state: Availability = { userKeySet: false, serverKeySet: null };
let loading: Promise<void> | null = null;
const listeners = new Set<() => void>();

function update(patch: Partial<Availability>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());
}

export function subscribeElevenLabs(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function elevenLabsAvailability(): Availability {
  return state;
}

export function setUserKeySet(isSet: boolean): void {
  update({ userKeySet: isSet });
}

/** After an administrator saved or removed the server's key. */
export function setServerKeySet(isSet: boolean): void {
  update({ serverKeySet: isSet });
}

/** Ask the server once whether it has a key; a failure counts as no key until asked again. */
export function loadServerKeyStatus(): Promise<void> {
  // A signed-out visitor generates nothing: the key status stays unknown, and nothing is asked.
  if (state.serverKeySet !== null || isGuestActive()) return Promise.resolve();
  loading ??= apiService
    .getTokenStatus()
    .then((status) => update({ serverKeySet: status.elevenlabs_api_key_set ?? false }))
    .catch((error: unknown) => {
      console.warn('[ElevenLabs] could not read whether the server has a key:', error);
      update({ serverKeySet: false });
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** The path the next sound takes, once the server was asked. */
export async function currentElevenLabsPath(): Promise<ElevenLabsPath> {
  if (!state.userKeySet) await loadServerKeyStatus();
  return chooseElevenLabsPath(state.userKeySet, state.serverKeySet ?? false);
}
