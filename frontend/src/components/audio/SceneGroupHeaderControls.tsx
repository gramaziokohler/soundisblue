'use client';

/** One-line header of a sound group (DAW and scene panel): chevron, name in the group colour, count, M / S and a level offset. */

import { useEffect, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { useCanEdit } from '@/hooks/useCanEdit';
import { useMuteSolo } from '@/hooks/useMuteSolo';
import { useAnalysisStore, useAudioControlsStore, useUIStore } from '@/store';
import { HoverTip } from '@/components/ui/HoverTip';
import { NestedMenu, type NestedMenuItem } from '@/components/ui/NestedMenu';
import { NumberField } from '@/components/ui/NumberField';
import { sceneGroupColorVar } from '@/lib/audio/utils/scene-groups';
import { sceneGroupDropAttrs } from '@/utils/sceneGroupActions';
import type { SceneGroup } from '@/types/sceneGroup';
import { SCENE_GROUP_FADER } from '@/utils/constants';

export interface SceneGroupHeaderControlsProps {
  /** Card index of the group's scene. */
  usageIndex: number;
  group: SceneGroup;
  /** Every group of the scene in display order (picks the group colour). */
  groups: SceneGroup[];
  /** `sceneGroupKey(sceneId, group.id)`: collapse, mute / solo, level offset and hover state. */
  groupKey: string;
  soundCount: number;
  collapsed: boolean;
  /** `daw`: in the track-head column (smaller text); `panel`: above the scene's sound cards. */
  variant: 'daw' | 'panel';
  /** A dragged track head is over this header. */
  isDropTarget?: boolean;
  /** Extra root style (the DAW sizes and pins its head cell). */
  style?: CSSProperties;
}

/** "+0 dB", "+3 dB", "−6 dB": the group level is an offset on top of each sound's own level. */
function formatOffsetDb(db: number): string {
  return `${db < 0 ? '−' : '+'}${Math.abs(db)} dB`;
}

function clampOffsetDb(db: number): number {
  return Math.max(SCENE_GROUP_FADER.MIN_DB, Math.min(SCENE_GROUP_FADER.MAX_DB, Math.round(db / SCENE_GROUP_FADER.STEP_DB) * SCENE_GROUP_FADER.STEP_DB));
}

/**
 * SceneGroupHeaderControls Component
 *
 * One line per sound group, shared by the DAW (`DAWGroupHeader`) and the scene panel (`SoundGenerationSection`):
 * both read the same stores, so collapse, mute / solo, level offset and hover stay in sync. The name is written in
 * the group's colour (no swatch); M / S and the level offset stay out of the way until the header is hovered or
 * focused, or one of them is not at its default (`.scene-group-header__mix`). M / S and collapse are playback
 * controls (also in the share view); rename (double-click the name), the level offset and the menu (Rename,
 * Delete group) are edits gated by `useCanEdit`. Shared cannot be renamed or deleted. The header is a drop target
 * for a dragged track head or sound card (`sceneGroupDropAttrs`).
 *
 * Usage:
 * ```tsx
 * <SceneGroupHeaderControls usageIndex={1} group={g} groups={groups} groupKey={key} soundCount={3}
 *   collapsed={false} variant="panel" />
 * ```
 */
export function SceneGroupHeaderControls({
  usageIndex, group, groups, groupKey, soundCount, collapsed, variant, isDropTarget = false, style,
}: SceneGroupHeaderControlsProps) {
  const canEdit = useCanEdit();
  const muteSolo = useMuteSolo();
  const volumeDb = useAudioControlsStore((s) => s.groupVolumesDb[groupKey] ?? SCENE_GROUP_FADER.DEFAULT_DB);
  const isHovered = useUIStore((s) => s.hoveredSceneGroupKey === groupKey);
  const [draftName, setDraftName] = useState<string | null>(null);
  const [isEditingLevel, setIsEditingLevel] = useState(false);
  const [menuAt, setMenuAt] = useState<{ x: number; y: number } | null>(null);
  const editable = canEdit && group.kind !== 'shared';

  // Leaving the header (or unmounting it) drops the 3D highlight.
  useEffect(() => () => {
    if (useUIStore.getState().hoveredSceneGroupKey === groupKey) useUIStore.getState().setHoveredSceneGroupKey(null);
  }, [groupKey]);

  const commitName = () => {
    const name = draftName?.trim();
    if (name && name !== group.name) useAnalysisStore.getState().renameSceneGroup(usageIndex, group.id, name);
    setDraftName(null);
  };
  const onNameKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commitName(); }
    else if (e.key === 'Escape') { e.preventDefault(); setDraftName(null); }
  };
  const openMenu = (e: MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (editable) setMenuAt({ x: e.clientX, y: e.clientY });
  };
  const menuItems: NestedMenuItem[] = [
    { kind: 'label', key: 'title', label: group.name },
    { kind: 'action', key: 'rename', label: 'Rename', onSelect: () => setDraftName(group.name) },
    {
      kind: 'action', key: 'delete', label: 'Delete group', danger: true,
      title: 'Its sounds go back to the Shared group',
      onSelect: () => useAnalysisStore.getState().removeSceneGroup(usageIndex, group.id),
    },
  ];

  const muted = muteSolo.isGroupMuted(groupKey);
  const soloed = muteSolo.isGroupSoloed(groupKey);
  // The series colours are tuned as fills: mixed towards the text colour they stay readable as small text.
  const groupColor = `color-mix(in srgb, var(${sceneGroupColorVar(groups, group.id)}) 70%, var(--foreground))`;
  const isDaw = variant === 'daw';
  const nameSize = isDaw ? '10px' : '11px';
  const mixActive = muted || soloed || volumeDb !== SCENE_GROUP_FADER.DEFAULT_DB || isEditingLevel;
  const toggleCollapsed = () => useUIStore.getState().toggleSceneGroupCollapsed(groupKey);

  const highlighted = isHovered || isDropTarget;
  return (
    <div
      {...sceneGroupDropAttrs(usageIndex, group.id)}
      role="group"
      aria-label={`Sound group ${group.name}`}
      className="scene-group-header"
      onMouseEnter={() => useUIStore.getState().setHoveredSceneGroupKey(groupKey)}
      onMouseLeave={() => useUIStore.getState().setHoveredSceneGroupKey(null)}
      onContextMenu={openMenu}
      style={{
        color: groupColor,
        backgroundColor: highlighted ? 'var(--color-primary-lighter)' : undefined,
        outline: isDropTarget ? '1px dashed var(--color-primary)' : undefined,
        ...style,
      }}
    >
      <HoverTip label={collapsed ? 'Expand group' : 'Collapse group'}>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); toggleCollapsed(); }}
          aria-label={collapsed ? 'Expand group' : 'Collapse group'}
          aria-expanded={!collapsed}
          className="scene-group-header__toggle"
        >
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" aria-hidden="true"
            style={{ transform: collapsed ? undefined : 'rotate(90deg)', transition: 'transform 150ms ease' }}>
            <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </HoverTip>
      {draftName !== null ? (
        <input
          type="text"
          autoFocus
          value={draftName}
          aria-label="Group name"
          onChange={(e) => setDraftName(e.target.value)}
          onKeyDown={onNameKeyDown}
          onBlur={commitName}
          onPointerDown={(e) => e.stopPropagation()}
          className="min-w-0 flex-1 bg-transparent text-foreground"
          style={{ fontSize: nameSize, fontWeight: 600, border: '1px solid var(--color-border-strong)', borderRadius: 'var(--radius-xs)' }}
        />
      ) : (
        <HoverTip label={editable ? `${group.name} — click to ${collapsed ? 'expand' : 'collapse'}, double-click to rename` : group.name}>
          <span
            onClick={toggleCollapsed}
            onDoubleClick={editable ? (e) => { e.stopPropagation(); setDraftName(group.name); } : undefined}
            className="min-w-0 truncate cursor-pointer"
            style={{ fontSize: nameSize, fontWeight: 600 }}
          >
            {group.name}
          </span>
        </HoverTip>
      )}
      <span className="flex-shrink-0 text-secondary-hover" style={{ fontSize: '9px' }}>
        {soundCount} sound{soundCount === 1 ? '' : 's'}
      </span>

      <div className="scene-group-header__mix" data-active={mixActive || undefined}>
        <HoverTip label={muted ? 'Unmute group' : 'Mute group'}>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); muteSolo.toggleGroupMute(groupKey); }}
            aria-label={muted ? 'Unmute group' : 'Mute group'}
            aria-pressed={muted}
            className="daw-ms-btn daw-ms-btn--mute"
          >
            M
          </button>
        </HoverTip>
        <HoverTip label={soloed ? 'Unsolo group' : 'Solo group'}>
          <button
            type="button"
            onClick={(e) => { e.stopPropagation(); muteSolo.toggleGroupSolo(groupKey); }}
            aria-label={soloed ? 'Unsolo group' : 'Solo group'}
            aria-pressed={soloed}
            className="daw-ms-btn daw-ms-btn--solo"
          >
            S
          </button>
        </HoverTip>
        {canEdit && (isEditingLevel ? (
          <span onPointerDown={(e) => e.stopPropagation()} className="flex items-center flex-shrink-0">
            <NumberField
              value={volumeDb}
              precision={0}
              autoFocus
              title="Group level offset (dB)"
              stableRange={{ min: SCENE_GROUP_FADER.MIN_DB, max: SCENE_GROUP_FADER.MAX_DB }}
              onCommit={(db) => {
                if (db !== null) useAudioControlsStore.getState().setGroupVolumeDb(groupKey, clampOffsetDb(db));
                setIsEditingLevel(false);
              }}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Escape') setIsEditingLevel(false); }}
            />
          </span>
        ) : (
          <HoverTip label="Group level, added to each sound's own level" note="Click to type a value, double-click to reset">
            <button
              type="button"
              onClick={(e) => { e.stopPropagation(); setIsEditingLevel(true); }}
              onDoubleClick={(e) => {
                e.stopPropagation();
                useAudioControlsStore.getState().setGroupVolumeDb(groupKey, SCENE_GROUP_FADER.DEFAULT_DB);
                setIsEditingLevel(false);
              }}
              aria-label={`Group level offset ${formatOffsetDb(volumeDb)}`}
              className="scene-group-header__level"
            >
              {formatOffsetDb(volumeDb)}
            </button>
          </HoverTip>
        ))}
      </div>
      {menuAt && <NestedMenu x={menuAt.x} y={menuAt.y} items={menuItems} onClose={() => setMenuAt(null)} />}
    </div>
  );
}
