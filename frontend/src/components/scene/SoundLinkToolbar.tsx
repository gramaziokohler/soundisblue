"use client";

/** Mini toolbar that floats above the selected sound in the 3D view: Unlink, or Link to object (then Link / Cancel). */

import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { promptMatchesCard, useSoundscapeStore, useSpeckleStore, useUIStore } from '@/store';
import { useSpeckleEngineStore } from '@/store/speckleEngineStore';
// Selector only (the store itself comes from the barrel above).
import { selectHighlightedSoundIndex } from '@/store/uiStore';
import { useCanEdit } from '@/hooks/useCanEdit';
import { isConfigGlobal } from '@/lib/audio/utils/global-source';
import { getLiveSoundPosition } from '@/lib/three/sound-live-position';
import { formatMoveLength } from '@/lib/acoustics/apply-seed-fix';
import { SOUND_TOOLBAR } from '@/utils/constants';
import type { SoundEvent } from '@/types';

interface SoundLinkToolbarProps {
  soundscapeData: SoundEvent[] | null;
  /** Object-picking mode for a card (page.tsx) and the card it links. */
  isLinkingEntity: boolean;
  linkingConfigIndex: number | null;
  onStartLinking?: (configIndex: number) => void;
  onFinishLinking?: () => void;
  onCancelLinking?: () => void;
  onUnlink?: (configIndex: number) => void;
}

const LinkGlyph = ({ broken = false }: { broken?: boolean }) => (
  <svg aria-hidden="true" className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
    {broken && <path strokeLinecap="round" strokeWidth={2} d="M4 20L20 4" />}
  </svg>
);

/** "+4 cm" below one metre, "+1.25 m" from it (never "+0 cm" for a real offset). */
function formatOffsetLength(offset: readonly number[]): string {
  return formatMoveLength(Math.hypot(offset[0], offset[1], offset[2]));
}

const buttonClass =
  'flex items-center gap-1.5 h-6 px-2 rounded-md text-xs font-medium text-foreground hover:bg-primary-lighter hover:text-blue-text transition-colors';

/**
 * SoundLinkToolbar
 *
 * Shown above the selected sound (focused, else the expanded card's; hidden
 * after a deselect in the 3D view). A linked sound offers
 * Unlink (it becomes a free sphere where it is; undoable), plus, when the geometry check lifted it off its surface,
 * "Simulated +N cm off the surface" with a Reset (the simulation then runs on the surface again). A free sound offers
 * Link to object, which starts the page's object-picking mode; while picking,
 * the toolbar holds Link (with the selected count) and Cancel, like Enter / Esc.
 * Follows the sound on screen every frame, beside its label chip (after its end, or under it when there is no room;
 * never over the name); hidden in the share view, for global
 * beds, when sounds are hidden, or when the sound is off screen.
 *
 * Usage:
 * ```tsx
 * <SoundLinkToolbar soundscapeData={data} isLinkingEntity={linking} linkingConfigIndex={idx}
 *   onStartLinking={start} onFinishLinking={finish} onCancelLinking={cancel} onUnlink={unlink} />
 * ```
 */
export function SoundLinkToolbar({
  soundscapeData,
  isLinkingEntity,
  linkingConfigIndex,
  onStartLinking,
  onFinishLinking,
  onCancelLinking,
  onUnlink,
}: SoundLinkToolbarProps) {
  const canEdit = useCanEdit();
  const highlightedSoundIndex = useUIStore(selectHighlightedSoundIndex);
  const showSoundSpheres = useUIStore((s) => s.showSoundSpheres);
  const isPicking = isLinkingEntity && linkingConfigIndex !== null;
  const index = isPicking ? linkingConfigIndex : highlightedSoundIndex;
  const config = useSoundscapeStore((s) => (index !== null ? s.soundConfigs[index] : undefined));
  const selectedCount = useSpeckleStore((s) => s.selectedObjectIds.length);

  const isLinked =
    !!config?.entities?.length ||
    !!soundscapeData?.some((s) => (s.prompt_index ?? 0) === index && s.entity_index !== undefined);
  // A linked sound the geometry check lifted off its surface (the simulation runs at position + offset).
  const offsetSound = soundscapeData?.find(
    (s) => !!s.simulation_offset && index !== null && promptMatchesCard(s.prompt_index ?? 0, index),
  );
  const visible = canEdit && showSoundSpheres && index !== null && !!config && !isConfigGlobal(config);

  const rootRef = useRef<HTMLDivElement>(null);
  const dataRef = useRef(soundscapeData);
  dataRef.current = soundscapeData;

  // Follow the sound on screen every frame (no React re-render).
  useEffect(() => {
    if (!visible || index === null) return;
    let frame = 0;
    const place = () => {
      frame = requestAnimationFrame(place);
      const el = rootRef.current;
      const { coordinator, viewer } = useSpeckleEngineStore.getState();
      const renderer = viewer?.getRenderer();
      const camera = renderer?.renderingCamera;
      const manager = coordinator?.getSoundSphereManager();
      const pos = getLiveSoundPosition(manager, index, dataRef.current);
      if (!el || !renderer || !camera || !pos) {
        if (el) el.style.visibility = 'hidden';
        return;
      }
      const rect = renderer.renderer.domElement.getBoundingClientRect();

      // Beside the sound's label chip (after its end, or under it when the right is out of room), never over it.
      const viewport = { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom };
      // The viewer's rendering camera is a perspective camera (the label sizing reads its fov).
      const chips = manager?.getLabelChipScreenRects(index, camera as THREE.PerspectiveCamera, viewport) ?? [];
      if (chips.length > 0) {
        const chip = {
          left: Math.min(...chips.map((c) => c.left)),
          top: Math.min(...chips.map((c) => c.top)),
          right: Math.max(...chips.map((c) => c.right)),
          bottom: Math.max(...chips.map((c) => c.bottom)),
        };
        const chipInView =
          chip.right > viewport.left && chip.left < viewport.right && chip.bottom > viewport.top && chip.top < viewport.bottom;
        el.style.visibility = chipInView ? 'visible' : 'hidden';
        const afterEnd = chip.right + SOUND_TOOLBAR.CHIP_GAP_PX;
        if (afterEnd + el.offsetWidth <= viewport.right) {
          el.style.transform = `translate(${Math.round(afterEnd)}px, ${Math.round((chip.top + chip.bottom) / 2)}px) translateY(-50%)`;
        } else {
          el.style.transform = `translate(${Math.round(chip.left)}px, ${Math.round(chip.bottom + SOUND_TOOLBAR.CHIP_GAP_PX)}px)`;
        }
        return;
      }

      // No label drawn (labels off, or the chip is under the interface): follow the sound itself.
      const ndc = pos.clone().project(camera as THREE.Camera);
      const x = rect.left + ((ndc.x + 1) / 2) * rect.width;
      const y = rect.top + ((1 - ndc.y) / 2) * rect.height;
      const onScreen = ndc.z < 1 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;
      el.style.visibility = onScreen ? 'visible' : 'hidden';
      el.style.transform = `translate(${Math.round(x + SOUND_TOOLBAR.OFFSET_X_PX)}px, ${Math.round(y - SOUND_TOOLBAR.OFFSET_Y_PX)}px) translateY(-100%)`;
    };
    place();
    return () => cancelAnimationFrame(frame);
  }, [visible, index]);

  if (!visible || index === null) return null;

  return (
    <div
      ref={rootRef}
      role="toolbar"
      aria-label="Sound link"
      className="fixed left-0 top-0 flex items-center gap-0.5 p-0.5 rounded-lg border border-border-strong shadow-sm"
      style={{ zIndex: SOUND_TOOLBAR.Z_INDEX, background: 'var(--color-overlay-bg)', visibility: 'hidden' }}
    >
      {isPicking ? (
        <>
          <span className="px-2 text-xs text-text-3">Select surfaces in the 3D view</span>
          <button
            type="button"
            className={`${buttonClass} ${selectedCount === 0 ? 'opacity-50 pointer-events-none' : ''}`}
            onClick={() => onFinishLinking?.()}
          >
            <LinkGlyph />
            {selectedCount > 0 ? `Link (${selectedCount})` : 'Link'}
          </button>
          <button type="button" className={buttonClass} onClick={() => onCancelLinking?.()}>
            Cancel
          </button>
        </>
      ) : isLinked ? (
        <>
          {offsetSound?.simulation_offset && (
            <>
              <span className="px-2 text-xs text-text-3">
                Simulated +{formatOffsetLength(offsetSound.simulation_offset)} off the surface
              </span>
              <button
                type="button"
                className={buttonClass}
                onClick={() => useSoundscapeStore.getState().updateSoundSimulationOffset(offsetSound.id, null)}
              >
                Reset
              </button>
            </>
          )}
          <button type="button" className={buttonClass} onClick={() => onUnlink?.(index)}>
            <LinkGlyph broken />
            Unlink
          </button>
        </>
      ) : (
        <button type="button" className={buttonClass} onClick={() => onStartLinking?.(index)}>
          <LinkGlyph />
          Link to object
        </button>
      )}
    </div>
  );
}
