'use client';

/** Shared layout of pre- and post-generation sound cards with mode content, position widget and volume slider. */

import { useState, useEffect, type ReactNode } from 'react';
import { VerticalVolumeSlider } from '@/components/ui/VerticalVolumeSlider';
import { PositionWidget } from '@/components/ui/PositionWidget';
import { SoundDirectivityRow } from './SoundDirectivityRow';
import { UI_VOLUME_SLIDER } from '@/utils/constants';
import { useBatchedSlider } from '@/hooks/useBatchedSlider';
import type { SoundDirectivity } from '@/types/directivity';
import { useCanEdit } from '@/hooks/useCanEdit';

/**
 * SoundCardBody
 *
 * Shared layout for both pre-generation and post-generation sound cards.
 * Renders:
 *   - Left column:
 *       1. Mode-specific main content (textarea, upload area, waveform, ...)
 *       2. Position (x/y/z) widget — always visible
 *   - Right column: level slider (dB(A) at 1 m)
 *
 * The vertical "Int." slider and the per-track "Interval mode" group were
 * removed — track interval settings now live in the DAW timeline's per-track
 * "Distribute evenly" panel.
 *
 * All slider state and batched-undo logic live here so it never needs to be
 * duplicated between SoundResultContent and SoundPreContent.
 */

export interface SoundCardBodyProps {
  /** Left slot: WaveSurfer (post-gen) or mode-specific UI (pre-gen) */
  mainContent: ReactNode;
  /** Rendered full-width above the flex row — use for headers that span both columns. */
  fullWidthHeader?: ReactNode;

  // ── Shared data ──────────────────────────────────────────────────────────
  /** Level in dB(A) at 1 m from the source (a global room tone: in the room). */
  levelDbA: number;
  /** Level a double-click resets to (the category default). */
  defaultLevelDbA: number;
  /** The card plays as a global room tone (no origin): the slider is the level in the room. */
  isRoomTone?: boolean;
  position?: [number, number, number];
  /** When defined the sound is entity-linked; position inputs are disabled. */
  entityIndex?: number;

  // ── Mute state ─────────────────────────────────────────────────────────────
  isMuted?: boolean;
  onMuteChange?: (muted: boolean) => void;

  // ── Directivity (radiation pattern + orientation of the source) ───────────
  directivity?: SoundDirectivity;
  /** When provided, the directivity picker renders under the position widget. */
  onUpdateDirectivity?: (next: SoundDirectivity | undefined) => void;

  // ── Callbacks ─────────────────────────────────────────────────────────────
  onVolumeChange?: (levelDbA: number) => void;
  onUpdatePosition?: (pos: [number, number, number]) => void;
  onUnlinkEntity?: () => void;

  /** Store ID used for batched-slider undo grouping ('audioControls' | 'soundscape'). */
  storeContext: string;
  /** When true, recolors icons/labels for legibility on a solid-blue generated card. */
  onBlueBackground?: boolean;
  /** Extra rows at the end of the left column (e.g. occurrence variation chips). */
  extraContent?: ReactNode;
}

export function SoundCardBody({
  mainContent,
  fullWidthHeader,
  levelDbA,
  defaultLevelDbA,
  isRoomTone = false,
  position,
  entityIndex,
  directivity,
  onUpdateDirectivity,
  isMuted = false,
  onMuteChange,
  onVolumeChange,
  onUpdatePosition,
  storeContext,
  onBlueBackground = false,
  extraContent,
}: SoundCardBodyProps) {
  // Share view: position / directivity / volume are edits — hidden.
  const canEdit = useCanEdit();
  // Local slider state for smooth visual feedback while dragging
  const [tempLevelDbA, setTempLevelDbA] = useState(levelDbA);

  // Sync with external state (e.g. undo/redo)
  useEffect(() => { setTempLevelDbA(levelDbA); }, [levelDbA]);

  const volumeSlider = useBatchedSlider<number>(
    storeContext,
    (v) => setTempLevelDbA(v),
    (v) => {
      onVolumeChange?.(v);
      if (v <= UI_VOLUME_SLIDER.MIN) {
        onMuteChange?.(true);
      } else if (isMuted) {
        onMuteChange?.(false);
      }
    },
  );

  const isLinked = entityIndex !== undefined;

  return (
    <div>
      {/* Full-width header slot — rendered outside the flex layout */}
      {fullWidthHeader && (
        <div className="mb-2">
          {fullWidthHeader}
        </div>
      )}
      <div className="flex gap-3 min-w-0">
      {/* ── Left column ── */}
      <div className="flex-1 min-w-0 overflow-hidden flex flex-col gap-1.5">

        {/* 1. Main content — always visible (textarea, upload area, waveform, etc.) */}
        {mainContent}

        {/* 2. Position widget — always visible when provided */}
        {canEdit && onUpdatePosition && (
          <div className="flex items-center gap-1.5 flex-shrink-0">
            <PositionWidget
              position={position}
              disabled={isLinked}
              disabledTitle="Position is controlled by the linked entity"
              onUpdatePosition={onUpdatePosition}
              onBlueBackground={onBlueBackground}
            />

          </div>
        )}

        {/* 3. Directivity — pattern picker (+ orientation when directional) */}
        {canEdit && onUpdateDirectivity && (
          <SoundDirectivityRow
            directivity={directivity}
            onChange={onUpdateDirectivity}
            onBlueBackground={onBlueBackground}
          />
        )}

        {/* 4. Extra rows (variation chips…) */}
        {canEdit && extraContent}
      </div>

      {/* ── Right column: level slider ── */}
      {canEdit && onVolumeChange && (
        <div className="flex gap-2 items-stretch">
          <VerticalVolumeSlider
            value={tempLevelDbA}
            min={UI_VOLUME_SLIDER.MIN}
            max={UI_VOLUME_SLIDER.MAX}
            step={UI_VOLUME_SLIDER.STEP}
            unit={UI_VOLUME_SLIDER.UNIT}
            precision={0}
            defaultValue={defaultLevelDbA}
            label={isRoomTone ? UI_VOLUME_SLIDER.ROOM_TONE_LABEL : UI_VOLUME_SLIDER.LABEL}
            hoverText={isRoomTone
              ? 'Level of this room tone in the room, in dB(A): it plays at the same level everywhere. Double-click to reset.'
              : 'Level of this sound at 1 m from its source, in dB(A). Distance and the room set what each listener hears. Double-click to reset.'}
            onDragStart={volumeSlider.onDragStart}
            onChange={volumeSlider.onChange}
            onChangeCommitted={volumeSlider.onCommit}
            onBlueBackground={onBlueBackground}
            fillHeight
          />
        </div>
      )}
    </div>
  </div>
  );
}
