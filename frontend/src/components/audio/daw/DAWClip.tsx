'use client';

/** One clip block on a DAW lane, drawing its cached waveform peaks with trim handles and variation or excluded states. */

import { useRef, useState, useCallback, useEffect, memo } from 'react';
import { API_BASE_URL, CLIP_VARIATION, DAW_CLIP_TRIM } from '@/utils/constants';
import { DAWClipTrimHandle } from './DAWClipTrimHandle';
import { subscribeColorTheme } from '@/utils/color-theme';
import { Spinner } from '@/components/ui/Spinner';
import { HoverTip } from '@/components/ui/HoverTip';
import { getAudioPeaks, type AudioPeaks } from '@/lib/audio/peaks-cache';
import { drawSilhouettePath } from '@/lib/audio/waveform-silhouette';
import type { IterationLink } from '@/types/audio';
import type { TrimEdge } from './daw-trim';

function waveformColor(muted: boolean): string {
  const styles = getComputedStyle(document.documentElement);
  return styles.getPropertyValue(muted ? '--color-border-strong' : '--color-secondary-hover').trim();
}

/** Draws a static waveform thumbnail from cached min/max peaks on a plain canvas. */
function PeaksCanvas({
  peaks,
  color,
  trimStart = 0,
  trimEnd = 1,
}: {
  peaks: AudioPeaks;
  color: string;
  /** Kept fraction (0–1) of the source; only this range of peaks is drawn. */
  trimStart?: number;
  trimEnd?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const draw = () => {
      const widthPx = container.clientWidth;
      const heightPx = container.clientHeight;
      if (widthPx <= 0 || heightPx <= 0) return;
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.max(1, Math.round(widthPx * dpr));
      canvas.height = Math.max(1, Math.round(heightPx * dpr));
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, widthPx, heightPx);

      // Continuous filled silhouette spanning every amplitude edge (no border).
      const total = peaks.min.length;
      const from = Math.min(total - 1, Math.max(0, Math.floor(trimStart * total)));
      const to = Math.min(total, Math.max(from + 1, Math.ceil(trimEnd * total)));
      const n = to - from;
      const mid = heightPx / 2;
      let globalPeak = 1e-6;
      for (let i = from; i < to; i++) {
        const mx = peaks.max[i] ?? 0;
        const mn = peaks.min[i] ?? 0;
        if (mx > globalPeak) globalPeak = mx;
        if (-mn > globalPeak) globalPeak = -mn;
      }
      const scale = mid / globalPeak;
      const top = new Float32Array(widthPx);
      const bottom = new Float32Array(widthPx);
      for (let x = 0; x < widthPx; x++) {
        const peakIdx = from + Math.min(n - 1, Math.floor(((x + 0.5) / widthPx) * n));
        const mx = peaks.max[peakIdx] ?? 0;
        const mn = peaks.min[peakIdx] ?? 0;
        top[x] = mid - mx * scale;
        bottom[x] = mid - mn * scale;
      }
      drawSilhouettePath(ctx, widthPx, top, bottom, color);
    };

    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(container);
    return () => ro.disconnect();
  }, [peaks, color, trimStart, trimEnd]);

  return (
    <div ref={containerRef} style={{ width: '100%', height: '100%' }}>
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
    </div>
  );
}

export interface DAWClipProps {
  clipKey: string;
  startMs: number;
  durationMs: number;
  pxPerSecond: number;
  audioUrl?: string;
  /** Kept fraction (0–1) of the source audio (sound-card trim). */
  trimStart?: number;
  trimEnd?: number;
  color: string;
  name: string;
  isMuted: boolean;
  isDraggable: boolean;
  isSelected: boolean;
  isOverlapping: boolean;
  isDragging: boolean;
  isDuplicating: boolean;
  /** Live delta (ms) applied while this clip is part of an in-progress drag; 0 otherwise. */
  previewOffsetMs: number;
  timelineDurationMs: number;
  iterationLink?: IterationLink;
  /** Solver-excluded ghost clip: shown hatched, never played. */
  isExcluded?: boolean;
  excludedReason?: string;
  /** Placed at its written time because its timing link failed: light amber outline. */
  reanchorReason?: string;
  /** Pitch / level offset of this occurrence, e.g. "+30 ct · −1.2 dB" ("" = none). */
  variationLabel?: string;
  onPointerDownClip: (e: React.PointerEvent<HTMLDivElement>) => void;
  /** Edge-trim handles are shown only when the clip's source length is known. */
  canTrim?: boolean;
  /** This clip's edge is being dragged right now. */
  isTrimming?: boolean;
  onPointerDownTrimEdge?: (e: React.PointerEvent<HTMLDivElement>, edge: TrimEdge) => void;
  onDelete: () => void;
  onDoubleClick?: () => void;
  onContextMenu: (x: number, y: number) => void;
  onHover?: () => void;
  onHoverEnd?: () => void;
}

function DAWClipImpl({
  clipKey,
  startMs,
  durationMs,
  pxPerSecond,
  audioUrl,
  trimStart,
  trimEnd,
  color,
  name,
  isMuted,
  isDraggable,
  isSelected,
  isOverlapping,
  isDragging,
  isDuplicating,
  previewOffsetMs,
  timelineDurationMs,
  iterationLink,
  isExcluded,
  excludedReason,
  reanchorReason,
  variationLabel,
  onPointerDownClip,
  canTrim,
  isTrimming,
  onPointerDownTrimEdge,
  onDelete,
  onDoubleClick,
  onContextMenu,
  onHover,
  onHoverEnd,
}: DAWClipProps) {
  const [isHovered, setIsHovered] = useState(false);
  const [isLoadingWaveform, setIsLoadingWaveform] = useState(false);
  const [peaks, setPeaks] = useState<AudioPeaks | null>(null);

  const effectiveStartMs = startMs + previewOffsetMs;
  const leftPx = (effectiveStartMs / 1000) * pxPerSecond;
  const clippedEndMs = Math.min(effectiveStartMs + durationMs, timelineDurationMs);
  const clippedWidthMs = Math.max(clippedEndMs - Math.max(effectiveStartMs, 0), 0);
  const widthPx = Math.max((clippedWidthMs / 1000) * pxPerSecond, 4);

  useEffect(() => {
    if (!audioUrl) {
      setPeaks(null);
      return;
    }
    const resolvedUrl =
      audioUrl.startsWith('blob:') || audioUrl.startsWith('http')
        ? audioUrl
        : `${API_BASE_URL}${audioUrl}`;

    let active = true;
    setIsLoadingWaveform(true);
    setPeaks(null);

    getAudioPeaks(audioUrl, resolvedUrl).then((result) => {
      if (!active) return;
      setPeaks(result);
      setIsLoadingWaveform(false);
    });

    return () => {
      active = false;
    };
  }, [audioUrl]);

  const [themeVersion, setThemeVersion] = useState(0);
  useEffect(() => subscribeColorTheme(() => setThemeVersion((v) => v + 1)), []);

  const handleContextMenuEvt = useCallback(
    (e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      e.stopPropagation();
      onContextMenu(e.clientX, e.clientY);
    },
    [onContextMenu],
  );

  const interactive = isSelected || isHovered || !!isTrimming;
  // Too-narrow clips keep their whole body draggable (zoom in to trim them).
  const showTrimHandles = !!canTrim && isDraggable && !isExcluded && !!onPointerDownTrimEdge
    && widthPx >= DAW_CLIP_TRIM.HANDLE_WIDTH_PX * 3;
  const interactiveWidth = isSelected ? '1.5px' : '1px';
  const interactiveBorder = `${interactiveWidth} solid ${
    isSelected ? 'var(--color-primary)' : isMuted ? 'rgba(150,150,150,0.4)' : color
  }`;
  const lateralBorder = `1px solid ${
    isMuted ? 'rgba(150,150,150,0.4)' : isOverlapping ? `${color}55` : color
  }`;

  const tipNote = isExcluded
    ? `Excluded: ${excludedReason ?? 'timing link could not be satisfied'}`
    : [
        reanchorReason ? `${reanchorReason}. Drag it to place it yourself.` : '',
        variationLabel ? `Variation ${variationLabel} (right-click to change)` : '',
      ].filter(Boolean).join(' — ') || undefined;

  return (
    <HoverTip label={name} note={tipNote}>
    <div
      onPointerDown={onPointerDownClip}
      onDoubleClick={onDoubleClick}
      onContextMenu={handleContextMenuEvt}
      onMouseEnter={() => { setIsHovered(true); onHover?.(); }}
      onMouseLeave={() => { setIsHovered(false); onHoverEnd?.(); }}
      style={{
        position: 'absolute',
        left: `${leftPx}px`,
        top: '4px',
        width: `${widthPx}px`,
        height: 'calc(100% - 8px)',
        backgroundColor: isMuted ? 'rgba(100,100,100,0.35)' : isOverlapping ? `${color}80` : `${color}bb`,
        borderRadius: '3px',
        borderTop: interactive ? interactiveBorder : 'none',
        borderBottom: interactive ? interactiveBorder : 'none',
        borderLeft: interactive ? interactiveBorder : lateralBorder,
        borderRight: interactive ? interactiveBorder : lateralBorder,
        boxShadow: isSelected ? '0 0 0 1.5px var(--color-primary)' : 'none',
        cursor: isDraggable
          ? isDragging
            ? isDuplicating ? 'copy' : 'grabbing'
            : 'grab'
          : 'pointer',
        overflow: 'hidden',
        boxSizing: 'border-box',
        transition: isDragging ? 'none' : 'opacity 0.1s',
        opacity: isDragging ? 0.8 : 1,
        zIndex: isDragging ? 30 : isSelected ? 12 : 10,
        userSelect: 'none',
        outline: isDragging && isDuplicating
          ? `2px dashed ${color}`
          : reanchorReason ? '1.5px dashed var(--color-warning-tint-border)' : 'none',
        outlineOffset: reanchorReason && !(isDragging && isDuplicating) ? '-1.5px' : undefined,
        ...(isExcluded
          ? {
              backgroundColor: 'color-mix(in srgb, var(--color-error) 20%, transparent)',
              backgroundImage:
                'repeating-linear-gradient(45deg, var(--color-error) 0, var(--color-error) 1px, transparent 1px, transparent 6px)',
              borderTop: '1px dashed var(--color-error)',
              borderBottom: '1px dashed var(--color-error)',
              borderLeft: '1px dashed var(--color-error)',
              borderRight: '1px dashed var(--color-error)',
              cursor: 'not-allowed',
              opacity: 0.9,
            }
          : {}),
      }}
      data-clip-key={clipKey}
    >
      {reanchorReason && !isExcluded && (
        <div
          style={{
            position: 'absolute', inset: 0, pointerEvents: 'none',
            backgroundColor: 'var(--color-warning-tint)',
          }}
        />
      )}

      <div style={{ width: '100%', height: '100%', pointerEvents: 'none', opacity: 0.75 }}>
        {peaks && <PeaksCanvas
            key={themeVersion}
            peaks={peaks}
            color={waveformColor(isMuted)}
            trimStart={trimStart}
            trimEnd={trimEnd}
          />}
      </div>

      {showTrimHandles && (['start', 'end'] as const).map((edge) => (
        <DAWClipTrimHandle
          key={edge}
          edge={edge}
          visible={interactive}
          active={!!isTrimming}
          onPointerDown={(e) => onPointerDownTrimEdge?.(e, edge)}
        />
      ))}

      {isLoadingWaveform && !isExcluded && (
        <div
          style={{
            position: 'absolute', inset: 0, display: 'flex', alignItems: 'center',
            justifyContent: 'center', pointerEvents: 'none', zIndex: 20,
          }}
        >
          <span style={{ display: 'flex', color: 'rgba(255,255,255,0.85)' }}>
            <Spinner size={12} />
          </span>
        </div>
      )}

      {variationLabel && !isExcluded && widthPx >= CLIP_VARIATION.LABEL_MIN_WIDTH_PX && (
        <span
          style={{
            position: 'absolute', left: 3, bottom: 2, pointerEvents: 'none', zIndex: 21,
            fontSize: '7px', lineHeight: 1, color: 'rgba(255,255,255,0.85)', backgroundColor: 'rgba(0,0,0,0.45)',
            borderRadius: '2px', padding: '1px 2px', whiteSpace: 'nowrap',
          }}
        >
          {variationLabel}
        </span>
      )}

      {isExcluded && (
        <div
          style={{
            position: 'absolute', inset: 0, display: 'flex', alignItems: 'center',
            justifyContent: 'center', pointerEvents: 'none', zIndex: 20,
          }}
        >
          <span
            style={{
              fontSize: '8px', fontWeight: 700, lineHeight: 1, color: 'var(--color-error)',
              backgroundColor: 'rgba(0,0,0,0.55)', borderRadius: '2px', padding: '1px 3px',
            }}
          >
            !
          </span>
        </div>
      )}

      <div
        style={{
          position: 'absolute', top: 2, right: 2, display: 'flex', gap: '2px',
          alignItems: 'center', zIndex: 31,
        }}
      >
        {iterationLink?.variantIndex !== undefined && (
          <span
            aria-label={`Variant ${String.fromCharCode(65 + iterationLink.variantIndex)}`}
            style={{
              pointerEvents: 'none', fontSize: '7px', fontWeight: 700, lineHeight: 1,
              color: 'rgba(255,255,255,0.92)', backgroundColor: 'rgba(0,0,0,0.65)',
              borderRadius: '2px', padding: '1px 2px', flexShrink: 0,
            }}
          >
            {String.fromCharCode(65 + iterationLink.variantIndex)}
          </span>
        )}

        {iterationLink?.entityNodeId && (
          <span
            aria-label={`Linked: ${iterationLink.entityNodeId}`}
            style={{
              pointerEvents: 'none', display: 'flex', alignItems: 'center', justifyContent: 'center',
              backgroundColor: 'rgba(0,0,0,0.65)', borderRadius: '2px', padding: '1px 2px',
              flexShrink: 0, fontSize: '7px', fontWeight: 700, lineHeight: 1, color: 'rgba(255,255,255,0.92)',
            }}
          >
            {iterationLink.entityIndex !== undefined ? iterationLink.entityIndex + 1 : ''}
          </span>
        )}

        {isHovered && !isExcluded && isDraggable && (
          <HoverTip label="Remove clip">
            <button
              onClick={(e) => { e.stopPropagation(); onDelete(); }}
              onPointerDown={(e) => e.stopPropagation()}
              style={{
                width: 13, height: 13, borderRadius: '2px', backgroundColor: 'var(--color-error)',
                border: 'none', color: 'white', fontSize: '9px', cursor: 'pointer', display: 'flex',
                alignItems: 'center', justifyContent: 'center', lineHeight: 1, padding: 0,
              }}
              aria-label="Remove clip"
            >
              ×
            </button>
          </HoverTip>
        )}
      </div>
    </div>
    </HoverTip>
  );
}

export const DAWClip = memo(DAWClipImpl);
