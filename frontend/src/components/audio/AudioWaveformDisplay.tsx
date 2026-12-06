'use client';

/** Canvas waveform of an audio buffer with channel labels, zoom and pan, and optional clear and download buttons. */

import { useEffect, useRef } from 'react';
import {
  extractWaveformData,
  formatIrDuration,
  getChannelNames,
  renderWaveform,
} from '@/lib/audio/utils/waveform-utils';
import { AUDIO_VISUALIZATION } from '@/utils/constants';
import { HoverTip, OptionalHoverTip } from '@/components/ui/HoverTip';
import { useResolvedColorTheme } from '@/hooks/useResolvedColorTheme';
import { useWaveformInteraction } from '@/hooks/useWaveformInteraction';
import { useElementSize } from '@/hooks/useElementSize';
import type { SEDAudioInfo } from '@/types';

interface AudioWaveformDisplayProps {
  /** Audio buffer to visualize */
  audioBuffer: AudioBuffer;
  /** Audio metadata for text display */
  audioInfo: SEDAudioInfo;
  /** Optional: Override waveform display enable/disable */
  enableWaveform?: boolean;
  /** Optional: Channel labels (e.g., ["L", "R"] for stereo) */
  channelLabels?: string[];
  /** Optional: Hide the metadata header above the waveform */
  hideTextInfo?: boolean;
  /** Optional: Callback to remove/clear this audio — shows an X button top-right */
  onClear?: () => void;
  /** Optional: Compact mode — reduces waveform height to fit tighter layouts */
  compact?: boolean;
  /** Optional: Callback fired when the user clicks "Download IR" — button only renders when provided */
  onDownload?: () => void;
  /** Optional: Multiplies every sample amplitude (import-irs gain scale). Default 1. */
  amplitudeScale?: number;
  /** Optional: Draw against a fixed full-scale 1.0 reference and show clip/mute state. */
  fullScale?: boolean;
  /** Optional: Fill the parent (which must have a definite size) instead of using the fixed preview size. */
  fill?: boolean;
}

/** Default waveform canvas height (CSS px) for a given channel count. */
export function getDefaultWaveformHeight(numChannels: number, compact = false): number {
  if (compact) return numChannels === 4 ? 112 : numChannels >= 8 ? 144 : 70;
  if (numChannels === 4) return Math.min(480, AUDIO_VISUALIZATION.WAVEFORM_HEIGHT * 1.6);
  if (numChannels >= 8) {
    // One row per channel: 9 rows (SOA) stay compact, 16 (TOA) get a taller panel
    return Math.min(
      AUDIO_VISUALIZATION.WAVEFORM_MAX_HEIGHT,
      Math.max(AUDIO_VISUALIZATION.WAVEFORM_HEIGHT * 1.6, numChannels * AUDIO_VISUALIZATION.WAVEFORM_ROW_HEIGHT),
    );
  }
  return AUDIO_VISUALIZATION.WAVEFORM_HEIGHT;
}

function DownloadIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

/**
 * Full impulse-response waveform for hover preview.
 * Shows amplitude axes, per-channel peak labels, and IR duration on the time axis.
 */
export function AudioWaveformDisplay({
  audioBuffer,
  audioInfo,
  enableWaveform = AUDIO_VISUALIZATION.ENABLE_WAVEFORM_DISPLAY,
  channelLabels,
  hideTextInfo = false,
  onClear,
  compact = false,
  onDownload,
  amplitudeScale,
  fullScale,
  fill = false,
}: AudioWaveformDisplayProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const colorTheme = useResolvedColorTheme();
  const fillSize = useElementSize(containerRef, fill);

  const resolvedChannelLabels = channelLabels ?? getChannelNames(audioBuffer.numberOfChannels);
  const { viewport, isDragging, resetViewport } = useWaveformInteraction({ canvasRef });

  useEffect(() => {
    if (!enableWaveform || !canvasRef.current || !audioBuffer || !containerRef.current) return;

    const canvas = canvasRef.current;
    const container = containerRef.current;

    let width: number;
    let height: number;
    if (fill) {
      if (fillSize.width <= 0 || fillSize.height <= 0) return;
      width = fillSize.width;
      height = fillSize.height;
    } else {
      width = Math.min(container.clientWidth, AUDIO_VISUALIZATION.WAVEFORM_WIDTH);
      height = getDefaultWaveformHeight(audioBuffer.numberOfChannels, compact);
    }
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;

    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.scale(dpr, dpr);
    }

    const waveformData = extractWaveformData(
      audioBuffer,
      AUDIO_VISUALIZATION.WAVEFORM_POINTS
    );

    renderWaveform(canvas, waveformData, resolvedChannelLabels, viewport, {
      amplitudeScale: amplitudeScale ?? 1,
      fullScale: fullScale ?? false,
    });
  }, [audioBuffer, enableWaveform, resolvedChannelLabels, viewport, compact, colorTheme, amplitudeScale, fullScale, fill, fillSize]);

  if (!enableWaveform) {
    return (
      <div
        className="p-3 rounded-lg border text-xs"
        style={{
          backgroundColor: 'var(--color-surface-2)',
          borderColor: 'var(--color-border-strong)',
          color: 'var(--color-secondary-hover)',
        }}
      >
        <p className="font-semibold mb-2" style={{ color: 'var(--color-foreground)' }}>
          Audio Information
        </p>
        <div className="space-y-1">
          <div className="flex justify-between gap-4">
            <span>File</span>
            <span className="truncate">{audioInfo.filename}</span>
          </div>
          <div className="flex justify-between gap-4">
            <span>Sample rate</span>
            <span>{audioInfo.sample_rate} Hz</span>
          </div>
          <div className="flex justify-between gap-4">
            <span>Channels</span>
            <span>{audioInfo.channels}</span>
          </div>
        </div>
      </div>
    );
  }

  const hoverNote = `${audioInfo.sample_rate} Hz · ${formatIrDuration(audioInfo.duration)} · ${audioInfo.channels}`;

  const graphBg = 'var(--color-secondary-lighter)';

  return (
    <OptionalHoverTip label={hideTextInfo ? undefined : audioInfo.filename} note={hoverNote}>
    <div
      ref={containerRef}
      className={fill ? 'relative overflow-hidden w-full h-full' : 'relative overflow-hidden'}
      style={fill ? undefined : { width: AUDIO_VISUALIZATION.WAVEFORM_WIDTH }}
    >
      {!hideTextInfo && (
        <div
          className="flex items-center justify-between gap-2 px-2 py-1.5"
          style={{ backgroundColor: graphBg }}
        >
          <div className="min-w-0">
            <p
              className="text-xs font-medium truncate"
              style={{ color: 'var(--color-foreground)' }}
            >
              {audioInfo.filename}
            </p>
            <p className="text-[10px] mt-0.5" style={{ color: 'var(--color-secondary-hover)' }}>
              {audioInfo.sample_rate} Hz · {audioInfo.channels}
            </p>
          </div>
          {onDownload && (
            <HoverTip label="Download IR">
              <button
                type="button"
                aria-label="Download IR"
                onClick={onDownload}
                className="shrink-0 flex items-center rounded p-1 transition-colors hover:opacity-80"
                style={{
                  background: 'transparent',
                  border: 'none',
                  color: 'var(--color-secondary-hover)',
                  cursor: 'pointer',
                }}
              >
                <DownloadIcon />
              </button>
            </HoverTip>
          )}
        </div>
      )}

      <div className={fill ? 'absolute inset-0' : 'relative'}>
        <canvas
          ref={canvasRef}
          className="block w-full"
          style={{
            cursor: isDragging ? 'grabbing' : viewport.zoom > 1 ? 'grab' : 'default',
            backgroundColor: graphBg,
          }}
        />

        {viewport.zoom > 1 && (
          <HoverTip label="Reset zoom (or double-click)">
            <button
              type="button"
              onClick={resetViewport}
              className={`absolute top-1 px-1.5 py-0.5 rounded text-[10px] transition-colors ${onClear ? 'right-7' : 'right-1'}`}
              style={{
                backgroundColor: 'var(--color-overlay-bg)',
                color: 'var(--color-foreground)',
                border: '1px solid var(--color-border-strong)',
              }}
            >
              Reset
            </button>
          </HoverTip>
        )}

      </div>
    </div>
    </OptionalHoverTip>
  );
}
