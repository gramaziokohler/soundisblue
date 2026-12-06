'use client';

/** Compact canvas thumbnail of an impulse response for sidebar IR rows, with loading, failed, low-energy and pinned states. */

import { useEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';
import { extractWaveformData } from '@/lib/audio/utils/waveform-utils';
import { useResolvedColorTheme } from '@/hooks/useResolvedColorTheme';
import { Spinner } from '@/components/ui/Spinner';
import { HoverTip, OptionalHoverTip } from '@/components/ui/HoverTip';
import { AMBISONIC, AUDIO_VISUALIZATION } from '@/utils/constants';

interface MiniIRWaveformProps {
  audioBuffer: AudioBuffer | null;
  className?: string;
  /** When true, renders transparent with white waveform strokes (simulation card). */
  onBlueBackground?: boolean;
  /** When true and no buffer is available yet, shows a small spinner (WAV still downloading/decoding). */
  loading?: boolean;
  /** When true (low-energy / very quiet IR), the thumbnail border and strokes render red. */
  lowEnergy?: boolean;
  /**
   * Multiplies every amplitude by this factor and draws against a fixed full-scale
   * 1.0 reference (so the peak visibly grows toward clip / shrinks toward mute).
   * When omitted, the thumbnail self-normalises to its own peak (legacy behavior).
   */
  amplitudeScale?: number;
  /** When provided the thumbnail is clickable (pins the full preview panel). */
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  /** True when this thumbnail's IR is the one shown in the pinned panel. */
  pinned?: boolean;
  /** Why the IR failed to load: shows a warning icon with this text as tooltip (a click retries). */
  error?: string;
}

const WIDTH = 56;
const MONO_HEIGHT = 22;
const AMBISONIC_HEIGHT = 40;

/** Thumbnail height: ambisonic IRs (4, 9 or 16 channels) stack their tracks in a taller box. */
function thumbnailHeight(channels: number | undefined): number {
  return (channels ?? 1) >= AMBISONIC.CHANNELS.FOA ? AMBISONIC_HEIGHT : MONO_HEIGHT;
}

/**
 * Compact impulse-response thumbnail for sidebar IR rows.
 * Renders mono as a single track; ambisonic IRs (4/9/16-ch) as stacked mini tracks.
 */
export function MiniIRWaveform({
  audioBuffer,
  className = '',
  onBlueBackground = false,
  loading = false,
  lowEnergy = false,
  amplitudeScale,
  onClick,
  pinned = false,
  error,
}: MiniIRWaveformProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const colorTheme = useResolvedColorTheme();
  const height = thumbnailHeight(audioBuffer?.numberOfChannels);

  const borderStyle = lowEnergy || error
    ? { borderColor: 'var(--color-warning)' }
    : onBlueBackground
      ? { borderColor: 'var(--color-on-blue)' }
      : { borderColor: 'var(--color-border-strong)' };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !audioBuffer) return;

    const numChannels = audioBuffer.numberOfChannels;
    const canvasHeight = thumbnailHeight(numChannels);

    const dpr = window.devicePixelRatio || 1;
    canvas.width = WIDTH * dpr;
    canvas.height = canvasHeight * dpr;
    canvas.style.width = `${WIDTH}px`;
    canvas.style.height = `${canvasHeight}px`;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.scale(dpr, dpr);

    const root = document.documentElement;
    const getCssVar = (v: string, fallback: string) =>
      getComputedStyle(root).getPropertyValue(v).trim() || fallback;

    const lineColor = lowEnergy
      ? getCssVar('--color-warning', '#f5b30b')
      : onBlueBackground
        ? getCssVar('--color-on-blue', '#ffffff')
        : getCssVar('--color-primary', '#002aff');
    const clipColor = getCssVar('--color-warning', '#f5b30b');

    ctx.clearRect(0, 0, WIDTH, canvasHeight);

    const waveformData = extractWaveformData(audioBuffer, Math.min(120, AUDIO_VISUALIZATION.WAVEFORM_POINTS));
    const trackHeight = canvasHeight / numChannels;
    const globalPeak = Math.max(...waveformData.channels.map((ch) => ch.peak), 1e-6);
    const fullScale = amplitudeScale !== undefined;
    const scale = amplitudeScale ?? 1;

    waveformData.channels.forEach((channelData, chIdx) => {
      const trackY = chIdx * trackHeight;
      const centerY = trackY + trackHeight / 2;
      const maxAmp = Math.max(trackHeight / 2 - 1, 1);

      const isClipping = fullScale && channelData.peak * scale > 1;
      ctx.strokeStyle = isClipping ? clipColor : lineColor;
      ctx.lineWidth = 1;

      const numPoints = channelData.amplitudes.length;
      for (let i = 0; i < numPoints; i++) {
        const amp = fullScale
          ? Math.min(1, channelData.amplitudes[i] * scale)
          : channelData.amplitudes[i] / globalPeak;
        const x = numPoints > 1 ? (i / (numPoints - 1)) * WIDTH : 0;
        const ampH = amp * maxAmp;
        ctx.beginPath();
        ctx.moveTo(x, centerY - ampH);
        ctx.lineTo(x, centerY + ampH);
        ctx.stroke();
      }
    });
  }, [audioBuffer, colorTheme, onBlueBackground, lowEnergy, amplitudeScale]);

  const borderClass = lowEnergy ? ' border-2' : '';
  const clickClass = onClick ? ' cursor-pointer' : '';
  const pinnedRingColor = onBlueBackground ? 'var(--color-on-blue)' : 'var(--color-primary)';
  const clickProps = onClick ? { onClick } : {};
  const pinTip = onClick ? (error ?? 'Click to pin a draggable preview') : undefined;

  if (!audioBuffer) {
    if (error && !loading) {
      return (
        <HoverTip label={error}>
          <div
            className={`shrink-0 rounded border bg-transparent${clickClass} ${className}`}
            {...clickProps}
            role="img"
            aria-label={error}
            style={{
              width: WIDTH,
              height: MONO_HEIGHT,
              ...borderStyle,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: 'var(--color-warning)',
            }}
          >
            <AlertTriangle size={12} />
          </div>
        </HoverTip>
      );
    }

    return (
      <OptionalHoverTip label={pinTip}>
        <div
          className={`shrink-0 rounded border bg-transparent${borderClass}${clickClass} ${className}`}
          {...clickProps}
          style={{
            width: WIDTH,
            height: MONO_HEIGHT,
            ...borderStyle,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {loading && (
            <span
              style={{
                display: 'flex',
                color: onBlueBackground ? 'var(--color-on-blue-muted)' : 'var(--color-secondary-hover)',
              }}
            >
              <Spinner size={12} />
            </span>
          )}
        </div>
      </OptionalHoverTip>
    );
  }

  return (
    <OptionalHoverTip label={pinTip}>
      <canvas
        ref={canvasRef}
        className={`shrink-0 rounded border bg-transparent${borderClass}${clickClass} ${className}`}
        style={pinned ? { ...borderStyle, boxShadow: `0 0 0 1px ${pinnedRingColor}` } : borderStyle}
        {...clickProps}
        width={WIDTH}
        height={height}
      />
    </OptionalHoverTip>
  );
}
