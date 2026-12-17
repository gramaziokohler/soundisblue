/** Hook telling whether ElevenLabs can make sounds: a key typed in Settings, or the server's key. */

import { useEffect, useSyncExternalStore } from 'react';
import {
  elevenLabsAvailability,
  loadServerKeyStatus,
  subscribeElevenLabs,
} from '@/services/elevenlabsAvailability';

/**
 * True when either key is there, so the model can be offered; false when neither is (or before the server answered).
 *
 * Usage:
 * ```tsx
 * const elevenLabsAvailable = useElevenLabsAvailable();
 * ```
 */
export function useElevenLabsAvailable(): boolean {
  const availability = useSyncExternalStore(subscribeElevenLabs, elevenLabsAvailability, elevenLabsAvailability);
  useEffect(() => {
    void loadServerKeyStatus();
  }, []);
  return availability.userKeySet || availability.serverKeySet === true;
}
