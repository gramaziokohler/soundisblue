'use client';

/** Horizontal timeline lane of one DAW track that places its clips by start time and duration. */

import { memo, useMemo } from 'react';
import { DAWClip } from './DAWClip';
import { DAW } from '@/utils/constants';
import type { IterationLink, TrimRange } from '@/types/audio';
import type { TrimEdge } from './daw-trim';
import type { TrimPreview } from './useClipTrimGesture';

export interface DAWLaneClip {
  clipKey: string;
  iterationIndex: number;
  startMs: number;
  durationMs: number;
  audioUrl?: string;
  /** Kept fraction (0–1) of the source audio; the waveform draws only this range. */
  trim?: TrimRange;
  /** Untrimmed source buffer length (ms); edge-trimming is disabled until known. */
  sourceDurationMs?: number;
  label: string;
  iterationLink?: IterationLink;
  /** True for a solver-excluded, display-only ghost clip. */
  excluded?: boolean;
  /** Why the iteration was excluded. */
  reason?: string;
  /** Set when the bake placed this clip at its written time (its link failed). */
  reanchorReason?: string;
  /** Pitch / level offset label of this occurrence ("" when none). */
  variationLabel?: string;
  /** The offset was set by hand in the clip menu. */
  variationOverridden?: boolean;
}

interface DAWLaneProps {
  soundId: string;
  /** CSS colour of the track's clips: its sound category. */
  color: string;
  /** CSS colour of the track's sound group (zone), washed over the lane; none outside a grouped scene. */
  zoneColor?: string;
  /** The track has several variants / plays from several objects: its clips say which one. */
  showVariantBadge: boolean;
  showEntityBadge: boolean;
  clips: DAWLaneClip[];
  pxPerSecond: number;
  trackHeight: number;
  timelineDurationMs: number;
  /** Muted, or not soloed while another track is soloed: the lane and its clips grey out. */
  isSilenced: boolean;
  isDraggable: boolean;
  selectedClipKeys: Set<string>;
  /** clipKey -> live drag offset (ms); only present for clips in the active gesture. */
  dragPreview: Record<string, number> | null;
  isDragging: boolean;
  isDuplicating: boolean;
  tickStepPx: number;
  onClipPointerDown: (e: React.PointerEvent<HTMLDivElement>, clip: DAWLaneClip) => void;
  /** Live edge-trim preview (one clip at most); overrides that clip's start/length/trim. */
  trimPreview?: TrimPreview | null;
  onClipTrimPointerDown?: (e: React.PointerEvent<HTMLDivElement>, clip: DAWLaneClip, edge: TrimEdge) => void;
  onClipContextMenu: (iterationIndex: number, x: number, y: number) => void;
  /** Right-click on the empty lane (not on a clip): the track menu at the cursor. */
  onLaneContextMenu?: (x: number, y: number) => void;
  onClipDoubleClick?: () => void;
  onClipHover?: (iterationIndex: number) => void;
  onClipHoverEnd?: () => void;
}

function overlaps(a: DAWLaneClip, b: DAWLaneClip): boolean {
  return a.startMs < b.startMs + b.durationMs && a.startMs + a.durationMs > b.startMs;
}

function DAWLaneImpl({
  soundId,
  color,
  zoneColor,
  showVariantBadge,
  showEntityBadge,
  clips,
  pxPerSecond,
  trackHeight,
  timelineDurationMs,
  isSilenced,
  isDraggable,
  selectedClipKeys,
  dragPreview,
  isDragging,
  isDuplicating,
  tickStepPx,
  onClipPointerDown,
  trimPreview,
  onClipTrimPointerDown,
  onClipContextMenu,
  onLaneContextMenu,
  onClipDoubleClick,
  onClipHover,
  onClipHoverEnd,
}: DAWLaneProps) {
  const contentWidth = (timelineDurationMs / 1000) * pxPerSecond;

  // Apply the live trim preview to its clip so the edge follows the pointer.
  const shownClips = useMemo(() => {
    if (!trimPreview || !clips.some((c) => c.clipKey === trimPreview.clipKey)) return clips;
    return clips.map((c) => (c.clipKey === trimPreview.clipKey
      ? { ...c, startMs: trimPreview.startMs, durationMs: trimPreview.durationMs, trim: trimPreview.trim }
      : c));
  }, [clips, trimPreview]);

  const overlapFlags = useMemo(() => {
    const flags = new Map<string, boolean>();
    for (let i = 0; i < shownClips.length; i++) {
      let ov = false;
      for (let j = 0; j < shownClips.length; j++) {
        if (i !== j && overlaps(shownClips[i], shownClips[j])) { ov = true; break; }
      }
      flags.set(shownClips[i].clipKey, ov);
    }
    return flags;
  }, [shownClips]);

  return (
    <div
      data-daw-lane={soundId}
      onContextMenu={onLaneContextMenu ? (e) => { e.preventDefault(); onLaneContextMenu(e.clientX, e.clientY); } : undefined}
      style={{
        flex: 1,
        position: 'relative',
        minWidth: `${contentWidth}px`,
        height: `${trackHeight}px`,
        borderBottom: '1px solid var(--color-border)',
        backgroundColor: isSilenced
          ? 'var(--color-daw-silenced-lane)'
          : zoneColor ? `color-mix(in srgb, ${zoneColor} ${DAW.GROUP_TINT_PERCENT}%, transparent)` : 'transparent',
        backgroundImage: `repeating-linear-gradient(90deg, var(--color-border) 0, var(--color-border) 1px, transparent 1px, transparent ${tickStepPx}px)`,
        backgroundPosition: '0 0',
      }}
    >
      {shownClips.map((clip) => (
        <DAWClip
          key={clip.clipKey}
          clipKey={clip.clipKey}
          startMs={clip.startMs}
          durationMs={clip.durationMs}
          pxPerSecond={pxPerSecond}
          audioUrl={clip.audioUrl}
          trimStart={clip.trim?.start}
          trimEnd={clip.trim?.end}
          color={color}
          name={clip.label}
          isMuted={isSilenced}
          isDraggable={isDraggable && !clip.excluded}
          isSelected={!clip.excluded && selectedClipKeys.has(clip.clipKey)}
          isOverlapping={overlapFlags.get(clip.clipKey) ?? false}
          isDragging={isDragging && dragPreview?.[clip.clipKey] !== undefined}
          isDuplicating={isDuplicating}
          previewOffsetMs={dragPreview?.[clip.clipKey] ?? 0}
          timelineDurationMs={timelineDurationMs}
          iterationLink={clip.iterationLink}
          showVariantBadge={showVariantBadge}
          showEntityBadge={showEntityBadge}
          isVariationOverridden={clip.variationOverridden}
          isExcluded={clip.excluded}
          excludedReason={clip.reason}
          reanchorReason={clip.excluded ? undefined : clip.reanchorReason}
          variationLabel={clip.excluded ? undefined : clip.variationLabel}
          onPointerDownClip={clip.excluded ? () => {} : (e) => onClipPointerDown(e, clip)}
          canTrim={!!clip.sourceDurationMs && !!onClipTrimPointerDown}
          isTrimming={trimPreview?.clipKey === clip.clipKey}
          onPointerDownTrimEdge={(e, edge) => onClipTrimPointerDown?.(e, clip, edge)}
          onDoubleClick={clip.excluded ? undefined : onClipDoubleClick}
          onContextMenu={clip.excluded ? () => {} : (x, y) => onClipContextMenu(clip.iterationIndex, x, y)}
          onHover={() => onClipHover?.(clip.iterationIndex)}
          onHoverEnd={onClipHoverEnd}
        />
      ))}
    </div>
  );
}

export const DAWLane = memo(DAWLaneImpl);
