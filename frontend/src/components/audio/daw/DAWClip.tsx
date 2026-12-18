'use client';

/** One clip block on a DAW lane, drawing its cached waveform peaks with trim handles and variation or excluded states. */

import { useRef, useState, useCallback, useEffect, memo } from 'react';
import { API_BASE_URL, CLIP_VARIATION, DAW, DAW_CLIP_TRIM } from '@/utils/constants';
import { DAWClipTrimHandle } from './DAWClipTrimHandle';
import { subscribeColorTheme } from '@/utils/color-theme';
import { resolveCssColor } from '@/utils/resolveCssColor';
import { Spinner } from '@/components/ui/Spinner';
import { HoverTip } from '@/components/ui/HoverTip';
import { getAudioPeaks, type AudioPeaks } from '@/lib/audio/peaks-cache';
import { drawSilhouettePath } from '@/lib/audio/waveform-silhouette';
import type { IterationLink } from '@/types/audio';
import type { TrimEdge } from './daw-trim';

const MUTED_COLOR = 'var(--color-secondary-hover)';

/** `percent` of `color` over nothing: the translucent fills and outlines of a clip. */
function tint(color: string, percent: number): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`;
}

/** Waveform colour: the clip's own hue darkened towards the text colour, so it reads on the clip's fill. */
function waveformColor(color: string, muted: boolean): string {
  return resolveCssColor(
    muted ? MUTED_COLOR : `color-mix(in srgb, ${color} ${DAW.CLIP_WAVEFORM_PERCENT}%, var(--foreground))`,
  );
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
  /** CSS colour of the clip (its sound category): fill, outline and waveform are shades of it. */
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
  /** The track has several variants: the clip shows which one it plays (A, B, …). */
  showVariantBadge?: boolean;
  /** The track plays from several objects: the clip shows the number of the one it is linked to. */
  showEntityBadge?: boolean;
  /** Solver-excluded ghost clip: shown hatched, never played. */
  isExcluded?: boolean;
  excludedReason?: string;
  /** Placed at its written time because its timing link failed: light amber outline. */
  reanchorReason?: string;
  /** Pitch / level offset of this occurrence, e.g. "+30 ct · −1.2 dB" ("" = none). */
  variationLabel?: string;
  /** The offset was set by hand (clip menu): its label stays visible; a seeded one shows on hover / selection only. */
  isVariationOverridden?: boolean;
  onPointerDownClip: (e: React.PointerEvent<HTMLDivElement>) => void;
  /** Edge-trim handles are shown only when the clip's source length is known. */
  canTrim?: boolean;
  /** This clip's edge is being dragged right now. */
  isTrimming?: boolean;
  onPointerDownTrimEdge?: (e: React.PointerEvent<HTMLDivElement>, edge: TrimEdge) => void;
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
  showVariantBadge,
  showEntityBadge,
  isExcluded,
  excludedReason,
  reanchorReason,
  variationLabel,
  isVariationOverridden,
  onPointerDownClip,
  canTrim,
  isTrimming,
  onPointerDownTrimEdge,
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

  // One hue per clip (its category; grey when silenced). Hover deepens the fill; selection deepens it
  // further and swaps the outline for the primary colour, so the two states never look alike.
  const hue = isMuted ? MUTED_COLOR : color;
  const fill = DAW.CLIP_FILL_PERCENT;
  const fillPercent = isSelected ? fill.SELECTED : isHovered || isTrimming ? fill.HOVER : isOverlapping ? fill.OVERLAP : fill.REST;
  const border = isSelected
    ? '1.5px solid var(--color-primary)'
    : `1px solid ${tint(hue, DAW.CLIP_BORDER_PERCENT)}`;

  const tipNote = isExcluded
    ? `Excluded: ${excludedReason ?? 'timing link could not be satisfied'}`
    : [
        reanchorReason ? `${reanchorReason}. Drag it to place it yourself.` : '',
        variationLabel ? `Variation ${variationLabel} (right-click to change)` : '',
      ].filter(Boolean).join(' — ') || undefined;

  const variantLetter = showVariantBadge && iterationLink?.variantIndex !== undefined
    ? String.fromCharCode(65 + iterationLink.variantIndex) : null;
  const entityNumber = showEntityBadge && iterationLink?.entityNodeId && iterationLink.entityIndex !== undefined
    ? iterationLink.entityIndex + 1 : null;
  const showVariation = !!variationLabel && !isExcluded && widthPx >= CLIP_VARIATION.LABEL_MIN_WIDTH_PX
    && (interactive || !!isVariationOverridden);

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
        backgroundColor: tint(hue, fillPercent),
        borderRadius: 'var(--radius-xs)',
        border,
        cursor: isDraggable
          ? isDragging
            ? isDuplicating ? 'copy' : 'grabbing'
            : 'grab'
          : 'pointer',
        overflow: 'hidden',
        boxSizing: 'border-box',
        transition: isDragging ? 'none' : 'background-color 0.1s, opacity 0.1s',
        opacity: isDragging ? 0.8 : 1,
        zIndex: isDragging ? 30 : isSelected ? 12 : 10,
        userSelect: 'none',
        outline: isDragging && isDuplicating
          ? `2px dashed ${hue}`
          : reanchorReason ? '1.5px dashed var(--color-warning-tint-border)' : 'none',
        outlineOffset: reanchorReason && !(isDragging && isDuplicating) ? '-1.5px' : undefined,
        ...(isExcluded
          ? {
              backgroundColor: tint('var(--color-error)', 20),
              backgroundImage:
                'repeating-linear-gradient(45deg, var(--color-error) 0, var(--color-error) 1px, transparent 1px, transparent 6px)',
              border: '1px dashed var(--color-error)',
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

      <div style={{ width: '100%', height: '100%', pointerEvents: 'none' }}>
        {peaks && <PeaksCanvas
            key={themeVersion}
            peaks={peaks}
            color={waveformColor(color, isMuted)}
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
          <span style={{ display: 'flex', color: 'var(--color-secondary-hover)' }}>
            <Spinner size={12} />
          </span>
        </div>
      )}

      {showVariation && (
        <span className="daw-clip-badge" style={{ position: 'absolute', left: 3, bottom: 2, zIndex: 21 }}>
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
          <span className="daw-clip-badge daw-clip-badge--error">!</span>
        </div>
      )}

      {(variantLetter !== null || entityNumber !== null) && (
        <div
          style={{
            position: 'absolute', top: 2, right: 2, display: 'flex', gap: '2px',
            alignItems: 'center', zIndex: 31, pointerEvents: 'none',
          }}
        >
          {variantLetter !== null && (
            <span className="daw-clip-badge" aria-label={`Variant ${variantLetter}`}>{variantLetter}</span>
          )}
          {entityNumber !== null && (
            <span className="daw-clip-badge" aria-label={`Linked object ${entityNumber}`}>{entityNumber}</span>
          )}
        </div>
      )}
    </div>
    </HoverTip>
  );
}

export const DAWClip = memo(DAWClipImpl);
