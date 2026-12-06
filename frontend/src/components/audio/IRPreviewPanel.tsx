'use client';

/** Impulse-response preview content and the pinned, draggable, resizable panel with impulse-response, energy-decay and frequency-response modes. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, X } from 'lucide-react';
import { ResponsePlot, type ResponsePlotSeries } from '@/components/acoustics/ResponsePlot';
import { AudioWaveformDisplay, getDefaultWaveformHeight } from '@/components/audio/AudioWaveformDisplay';
import { FrequencyResponseDisplay } from '@/components/audio/FrequencyResponseDisplay';
import { HoverTip } from '@/components/ui/HoverTip';
import { getChannelNames } from '@/lib/audio/utils/waveform-utils';
import { clampToViewport, clampToViewportHeight, clampToViewportWidth } from '@/utils/scale';
import { AUDIO_VISUALIZATION, IR_PREVIEW_PANEL } from '@/utils/constants';
import { AcousticMetricsTable } from '@/components/layout/sidebar/acoustics/AcousticMetricsTable';
import type { BandMetrics } from '@/lib/acoustics/band-metrics';
import type { AcousticParameters } from '@/utils/acousticMetrics';
import { useUIStore } from '@/store';

type IRPreviewMode = 'impulse' | 'decay' | 'frequency';

export interface IRPreviewLayout {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Panel border (CSS px, both sides) added to the content size. */
const PANEL_BORDER = 2;

/** Default panel height for an IR with `channels` channels: header + the metrics table when the IR
 *  has one (with its band rows when expanded) + one waveform row per channel. */
function defaultPanelHeight(channels: number, withMetrics: boolean, bandsShown: boolean): number {
  const metrics = withMetrics ? IR_PREVIEW_PANEL.METRICS_HEIGHT + (bandsShown ? IR_PREVIEW_PANEL.METRICS_BANDS_HEIGHT : 0) : 0;
  return IR_PREVIEW_PANEL.HEADER_HEIGHT + metrics + getDefaultWaveformHeight(channels) + PANEL_BORDER;
}

const MODES: Array<{ id: IRPreviewMode; label: string; title: string }> = [
  { id: 'impulse', label: 'IR', title: 'Impulse response' },
  { id: 'decay', label: 'Decay', title: 'Energy decay (Schroeder integral)' },
  { id: 'frequency', label: 'FR', title: 'Frequency response' },
];

export interface IRPreviewContentProps {
  name: string;
  /** Sample rate of the IR file (the decoded buffer may have been resampled by the browser). */
  sampleRate: number;
  channelLabel: string;
  audioBuffer: AudioBuffer;
  mode: IRPreviewMode;
  onModeChange: (mode: IRPreviewMode) => void;
  onDownload: () => void;
  /** Shows a close button when provided. */
  onClose?: () => void;
  /** Pointer handlers that turn the header into a drag handle. */
  dragHandlers?: React.HTMLAttributes<HTMLDivElement>;
  amplitudeScale?: number;
  fullScale?: boolean;
  /** Graph fills the parent's remaining space (parent needs a definite height). */
  fill?: boolean;
  /** Single numbers of this IR, shown under the graph (both views). */
  acousticParams?: AcousticParameters | null;
  /** Per-octave-band metrics of this IR: the metrics table's expandable band rows. */
  bandMetrics?: BandMetrics | null;
}

/**
 * The responses the decay plot draws for an IR: both channels of a stereo IR (L, R), else its first
 * channel (mono, or W for ambisonics). The decay is normalised, so the gain preview does not apply.
 */
function decaySeries(audioBuffer: AudioBuffer): ResponsePlotSeries[] {
  const count = audioBuffer.numberOfChannels;
  const names = getChannelNames(count);
  return (count === 2 ? [0, 1] : [0]).map((channel) => ({
    name: count === 1 ? '' : count === 2 ? names[channel] : `${names[channel]} channel`,
    samples: audioBuffer.getChannelData(channel),
    sampleRate: audioBuffer.sampleRate,
  }));
}

/**
 * Header (name, IR/Decay/FR toggle, download, optional close) + graph shared by the
 * hover preview and the pinned panel.
 */
export function IRPreviewContent({
  name,
  sampleRate,
  channelLabel,
  audioBuffer,
  mode,
  onModeChange,
  onDownload,
  onClose,
  dragHandlers,
  amplitudeScale,
  fullScale,
  fill = false,
  acousticParams,
  bandMetrics,
}: IRPreviewContentProps) {
  const iconBtn = 'shrink-0 flex items-center justify-center rounded p-1 transition-colors hover:bg-secondary-light';
  const draggable = dragHandlers !== undefined;
  const bandsExpanded = useUIStore((s) => s.irPreviewBandsExpanded);
  const series = useMemo(() => decaySeries(audioBuffer), [audioBuffer]);

  return (
    <div
      className={fill ? 'flex flex-col w-full h-full' : 'flex flex-col'}
      style={fill ? undefined : { width: AUDIO_VISUALIZATION.WAVEFORM_WIDTH }}
    >
      <div
        className={`flex items-center gap-2 px-2 shrink-0 select-none ${draggable ? 'cursor-grab active:cursor-grabbing' : ''}`}
        style={{
          height: IR_PREVIEW_PANEL.HEADER_HEIGHT,
          backgroundColor: 'var(--color-secondary-lighter)',
          touchAction: draggable ? 'none' : undefined,
        }}
        {...dragHandlers}
      >
        <HoverTip label={name}>
          <div className="min-w-0 flex-1">
            <p className="text-xs font-medium truncate" style={{ color: 'var(--color-foreground)' }}>{name}</p>
            <p className="text-[10px] truncate" style={{ color: 'var(--color-secondary-hover)' }}>
              {sampleRate} Hz · {channelLabel}
            </p>
          </div>
        </HoverTip>
        <div
          data-no-drag
          role="group"
          aria-label="Preview mode"
          className="flex shrink-0 rounded border overflow-hidden"
          style={{ borderColor: 'var(--color-border-strong)' }}
        >
          {MODES.map((m) => (
            <HoverTip key={m.id} label={m.title}>
              <button
                type="button"
                aria-label={m.title}
                aria-pressed={mode === m.id}
                onClick={() => onModeChange(m.id)}
                className="px-1.5 py-0.5 text-[10px] font-medium transition-colors"
                style={
                  mode === m.id
                    ? { backgroundColor: 'var(--color-primary)', color: 'var(--color-on-blue)' }
                    : { backgroundColor: 'transparent', color: 'var(--color-secondary-hover)' }
                }
              >
                {m.label}
              </button>
            </HoverTip>
          ))}
        </div>
        <HoverTip label="Download IR">
          <button
            data-no-drag
            type="button"
            aria-label="Download IR"
            onClick={onDownload}
            className={iconBtn}
            style={{ color: 'var(--color-secondary-hover)' }}
          >
            <Download size={12} />
          </button>
        </HoverTip>
        {onClose && (
          <HoverTip label="Close">
            <button
              data-no-drag
              type="button"
              aria-label="Close"
              onClick={onClose}
              className={iconBtn}
              style={{ color: 'var(--color-secondary-hover)' }}
            >
              <X size={12} />
            </button>
          </HoverTip>
        )}
      </div>

      <div className={fill ? 'relative flex-1 min-h-0' : undefined}>
        {mode === 'impulse' ? (
          <AudioWaveformDisplay
            audioBuffer={audioBuffer}
            audioInfo={{
              filename: name,
              sample_rate: sampleRate,
              channels: channelLabel,
              duration: audioBuffer.duration,
              num_samples: audioBuffer.length,
            }}
            enableWaveform={true}
            hideTextInfo={true}
            amplitudeScale={amplitudeScale}
            fullScale={fullScale}
            fill={fill}
          />
        ) : mode === 'decay' ? (
          <div className={fill ? 'h-full px-2' : 'px-2'}>
            <ResponsePlot
              series={series}
              fill={fill}
              height={getDefaultWaveformHeight(audioBuffer.numberOfChannels)}
            />
          </div>
        ) : (
          <FrequencyResponseDisplay audioBuffer={audioBuffer} amplitudeScale={amplitudeScale} fill={fill} />
        )}
      </div>

      {(acousticParams || bandMetrics) && (
        <div
          className="shrink-0 overflow-x-auto px-2 py-1.5"
          style={{ backgroundColor: 'var(--color-secondary-lighter)', borderTop: '1px solid var(--color-border)' }}
        >
          <AcousticMetricsTable
            params={acousticParams ?? null}
            bands={bandMetrics ?? null}
            tone="surface"
            expanded={bandsExpanded}
            onExpandedChange={(v) => useUIStore.getState().setIrPreviewBandsExpanded(v)}
          />
        </div>
      )}
    </div>
  );
}

export interface IRPreviewPanelProps extends Omit<IRPreviewContentProps, 'dragHandlers' | 'fill'> {
  /** Remembered layout (position + size); null = default size at `defaultPosition`. Its height is
   *  reused only for an IR with the same `channels`. */
  savedLayout: { x: number; y: number; width?: number; height?: number; channels?: number } | null;
  defaultPosition: { x: number; y: number };
  /** Called when a drag or resize ends, so the layout can be remembered (with the channel count). */
  onLayoutCommit: (layout: IRPreviewLayout & { channels: number }) => void;
}

/**
 * Pinned, draggable, resizable and closable impulse-response preview with an
 * impulse-response / frequency-response toggle. Drag by the header, resize from the bottom-right corner.
 *
 * Usage:
 * `<IRPreviewPanel name="IR" sampleRate={48000} channelLabel="Mono" audioBuffer={buf} mode="impulse"
 *   onModeChange={...} onClose={...} onDownload={...} savedLayout={null}
 *   defaultPosition={{ x: 100, y: 100 }} onLayoutCommit={...} />`
 */
export function IRPreviewPanel({
  savedLayout,
  defaultPosition,
  onLayoutCommit,
  ...content
}: IRPreviewPanelProps) {
  const panelRef = useRef<HTMLDivElement>(null);
  const channels = content.audioBuffer.numberOfChannels;
  const withMetrics = !!content.bandMetrics || !!content.acousticParams;
  const bandsShown = useUIStore((s) => s.irPreviewBandsExpanded) && !!content.bandMetrics;
  const [layout, setLayout] = useState<IRPreviewLayout>(() => {
    const width = clampToViewportWidth(
      savedLayout?.width ?? AUDIO_VISUALIZATION.WAVEFORM_WIDTH + PANEL_BORDER,
      IR_PREVIEW_PANEL.MIN_WIDTH,
      IR_PREVIEW_PANEL.MARGIN * 2,
    );
    const savedHeight = savedLayout?.channels === channels ? savedLayout.height : undefined;
    const height = clampToViewportHeight(
      savedHeight ?? defaultPanelHeight(channels, withMetrics, bandsShown),
      IR_PREVIEW_PANEL.MIN_HEIGHT,
      IR_PREVIEW_PANEL.MARGIN * 2,
    );
    const pos = clampToViewport(
      savedLayout?.x ?? defaultPosition.x,
      savedLayout?.y ?? defaultPosition.y,
      width,
      height,
      IR_PREVIEW_PANEL.MARGIN,
    );
    return { ...pos, width, height };
  });
  const layoutRef = useRef(layout);
  const gestureRef = useRef<
    | { kind: 'drag'; px: number; py: number; start: IRPreviewLayout }
    | { kind: 'resize'; px: number; py: number; start: IRPreviewLayout }
    | null
  >(null);

  const updateLayout = useCallback((next: IRPreviewLayout) => {
    layoutRef.current = next;
    setLayout(next);
  }, []);

  // Pinning an IR with another channel count, or with / without metrics, re-fits the height;
  // showing / hiding the band rows grows / shrinks it by their height, so the graph keeps its size.
  const shownKeyRef = useRef(`${channels}:${withMetrics}`);
  const bandsShownRef = useRef(bandsShown);
  useEffect(() => {
    const key = `${channels}:${withMetrics}`;
    const bandsToggled = bandsShownRef.current !== bandsShown;
    bandsShownRef.current = bandsShown;
    const l = layoutRef.current;
    let target: number;
    if (shownKeyRef.current !== key) {
      shownKeyRef.current = key;
      target = defaultPanelHeight(channels, withMetrics, bandsShown);
    } else if (bandsToggled) {
      target = l.height + (bandsShown ? 1 : -1) * IR_PREVIEW_PANEL.METRICS_BANDS_HEIGHT;
    } else {
      return;
    }
    const height = clampToViewportHeight(target, IR_PREVIEW_PANEL.MIN_HEIGHT, IR_PREVIEW_PANEL.MARGIN * 2);
    updateLayout({ ...l, ...clampToViewport(l.x, l.y, l.width, height, IR_PREVIEW_PANEL.MARGIN), height });
  }, [channels, withMetrics, bandsShown, updateLayout]);

  // Re-fit after a viewport resize.
  useEffect(() => {
    const onResize = () => {
      const l = layoutRef.current;
      const width = clampToViewportWidth(l.width, IR_PREVIEW_PANEL.MIN_WIDTH, IR_PREVIEW_PANEL.MARGIN * 2);
      const height = clampToViewportHeight(l.height, IR_PREVIEW_PANEL.MIN_HEIGHT, IR_PREVIEW_PANEL.MARGIN * 2);
      const pos = clampToViewport(l.x, l.y, width, height, IR_PREVIEW_PANEL.MARGIN);
      if (pos.x !== l.x || pos.y !== l.y || width !== l.width || height !== l.height) {
        updateLayout({ ...pos, width, height });
      }
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [updateLayout]);

  const startGesture = (kind: 'drag' | 'resize') => (e: React.PointerEvent<HTMLElement>) => {
    if ((e.target as HTMLElement).closest('[data-no-drag]')) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    gestureRef.current = { kind, px: e.clientX, py: e.clientY, start: layoutRef.current };
    e.preventDefault();
    e.stopPropagation();
  };

  const moveGesture = (e: React.PointerEvent<HTMLElement>) => {
    const g = gestureRef.current;
    if (!g) return;
    const dx = e.clientX - g.px;
    const dy = e.clientY - g.py;
    if (g.kind === 'drag') {
      const pos = clampToViewport(g.start.x + dx, g.start.y + dy, g.start.width, g.start.height, IR_PREVIEW_PANEL.MARGIN);
      updateLayout({ ...g.start, ...pos });
    } else {
      const maxW = window.innerWidth - g.start.x - IR_PREVIEW_PANEL.MARGIN;
      const maxH = window.innerHeight - g.start.y - IR_PREVIEW_PANEL.MARGIN;
      updateLayout({
        ...g.start,
        width: Math.max(IR_PREVIEW_PANEL.MIN_WIDTH, Math.min(maxW, g.start.width + dx)),
        height: Math.max(IR_PREVIEW_PANEL.MIN_HEIGHT, Math.min(maxH, g.start.height + dy)),
      });
    }
  };

  const endGesture = () => {
    if (!gestureRef.current) return;
    gestureRef.current = null;
    onLayoutCommit({ ...layoutRef.current, channels });
  };

  return createPortal(
    <div
      ref={panelRef}
      className="fixed z-[9999] rounded-lg border overflow-hidden shadow-lg"
      style={{
        left: layout.x,
        top: layout.y,
        width: layout.width,
        height: layout.height,
        borderColor: 'var(--color-border-strong)',
        backgroundColor: 'var(--color-surface)',
      }}
    >
      <IRPreviewContent
        {...content}
        fill
        dragHandlers={{
          onPointerDown: startGesture('drag'),
          onPointerMove: moveGesture,
          onPointerUp: endGesture,
          onPointerCancel: endGesture,
        }}
      />
      <HoverTip label="Resize">
        <div
          className="absolute bottom-0 right-0 z-10 w-4 h-4 cursor-nwse-resize"
          style={{
            touchAction: 'none',
            background:
              'linear-gradient(135deg, transparent 50%, var(--color-border-strong) 50%, var(--color-border-strong) 60%, transparent 60%, transparent 75%, var(--color-border-strong) 75%, var(--color-border-strong) 85%, transparent 85%)',
          }}
          onPointerDown={startGesture('resize')}
          onPointerMove={moveGesture}
          onPointerUp={endGesture}
          onPointerCancel={endGesture}
        />
      </HoverTip>
    </div>,
    document.body,
  );
}
