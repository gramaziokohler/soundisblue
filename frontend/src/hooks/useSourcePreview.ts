/** Hook playing a dry preview of a single source mode choice (hold a chip to listen) on the selected output device. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { sourceChoiceFile } from '@/lib/audio/anechoic-sounds';
import { registerOutputDeviceTarget } from '@/lib/audio/output-device';
import type { SourceSoundChoice } from '@/types/sceneWorkflow';

export interface SourcePreview {
  /** Id of the choice playing, or null. */
  playingId: string | null;
  play: (choice: SourceSoundChoice) => void;
  stop: () => void;
}

/**
 * Dry preview of a recording or imported file, outside the spatial scene: one
 * media element per composer, routed to the user's output device. A newer
 * `play` or a `stop` wins over a download still in flight.
 *
 * Usage:
 * ```tsx
 * const preview = useSourcePreview();
 * <button onPointerDown={() => preview.play(choice)} onPointerUp={preview.stop} />
 * ```
 */
export function useSourcePreview(): SourcePreview {
  const [playingId, setPlayingId] = useState<string | null>(null);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const unregisterRef = useRef<(() => void) | null>(null);
  const urlsRef = useRef(new Map<string, string>());
  // Bumped by every play / stop: a play whose download resolves late is dropped.
  const requestRef = useRef(0);

  const stop = useCallback(() => {
    requestRef.current += 1;
    audioRef.current?.pause();
    setPlayingId(null);
  }, []);

  const play = useCallback((choice: SourceSoundChoice) => {
    const request = ++requestRef.current;
    void (async () => {
      let url = urlsRef.current.get(choice.id);
      if (!url) {
        url = URL.createObjectURL(await sourceChoiceFile(choice));
        urlsRef.current.set(choice.id, url);
      }
      if (request !== requestRef.current) return;
      let audio = audioRef.current;
      if (!audio) {
        audio = new Audio();
        audio.onended = () => setPlayingId(null);
        audioRef.current = audio;
        unregisterRef.current = registerOutputDeviceTarget(audio);
      }
      audio.src = url;
      setPlayingId(choice.id);
      await audio.play();
    })().catch((err: unknown) => {
      if (request === requestRef.current) setPlayingId(null);
      console.warn('[source preview] could not play', choice.id, err);
    });
  }, []);

  useEffect(() => {
    const urls = urlsRef.current;
    return () => {
      audioRef.current?.pause();
      unregisterRef.current?.();
      urls.forEach((url) => URL.revokeObjectURL(url));
      urls.clear();
    };
  }, []);

  return { playingId, play, stop };
}
