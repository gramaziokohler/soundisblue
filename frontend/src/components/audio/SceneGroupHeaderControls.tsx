'use client';

/** Header of a sound group (DAW and scene panel): chevron, colour swatch, name, sound count, M / S and a fader. */

import { useEffect, useState, type CSSProperties, type KeyboardEvent, type MouseEvent } from 'react';
import { useCanEdit } from '@/hooks/useCanEdit';
import { useMuteSolo } from '@/hooks/useMuteSolo';
import { useAnalysisStore, useAudioControlsStore, useUIStore } from '@/store';
import { HoverTip } from '@/components/ui/HoverTip';
import { NestedMenu, type NestedMenuItem } from '@/components/ui/NestedMenu';
import { RangeSlider } from '@/components/ui/RangeSlider';
import { sceneGroupColorVar } from '@/lib/audio/utils/scene-groups';
import { sceneGroupDropAttrs } from '@/utils/sceneGroupActions';
import type { SceneGroup } from '@/types/sceneGroup';
import { DAW, SCENE_GROUP_FADER } from '@/utils/constants';

export interface SceneGroupHeaderControlsProps {
  /** Card index of the group's scene. */
  usageIndex: number;
  group: SceneGroup;
  /** Every group of the scene in display order (picks the swatch colour). */
  groups: SceneGroup[];
  /** `sceneGroupKey(sceneId, group.id)`: collapse, mute / solo, fader and hover state. */
  groupKey: string;
  soundCount: number;
  collapsed: boolean;
  /** `daw`: two rows in the track-head column; `panel`: one row above the scene's sound cards. */
  variant: 'daw' | 'panel';
  /** A dragged track head is over this header. */
  isDropTarget?: boolean;
  /** Extra root style (the DAW sizes and pins its head cell). */
  style?: CSSProperties;
}

const MS_BUTTON_STYLE: CSSProperties = {
  fontSize: '8px', padding: '1px 4px', borderRadius: 'var(--radius-xs)', border: 'none', cursor: 'pointer',
  fontWeight: 600, lineHeight: 1.5, flexShrink: 0,
};

/**
 * SceneGroupHeaderControls Component
 *
 * One header per sound group, shared by the DAW (`DAWGroupHeader`) and the scene panel (`SoundGenerationSection`):
 * both read the same stores, so collapse, mute / solo, fader and hover stay in sync. M / S and collapse are
 * playback controls (also in the share view); rename (double-click the name), the fader and the menu (Rename,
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
  const swatch = `var(${sceneGroupColorVar(groups, group.id)})`;
  const isDaw = variant === 'daw';

  const titleRow = (
    <div className="flex items-center min-w-0" style={{ gap: 'var(--card-space-xs)', flex: isDaw ? undefined : 1 }}>
      <HoverTip label={collapsed ? 'Expand group' : 'Collapse group'}>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); useUIStore.getState().toggleSceneGroupCollapsed(groupKey); }}
          aria-label={collapsed ? 'Expand group' : 'Collapse group'}
          aria-expanded={!collapsed}
          className="flex items-center justify-center flex-shrink-0 cursor-pointer text-secondary-hover"
          style={{ border: 'none', background: 'transparent', padding: 0 }}
        >
          <svg width="8" height="8" viewBox="0 0 16 16" fill="none" aria-hidden="true"
            style={{ transform: collapsed ? undefined : 'rotate(90deg)', transition: 'transform 150ms ease' }}>
            <path d="M6 3l5 5-5 5" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </button>
      </HoverTip>
      <span aria-hidden="true" className="category-dot flex-shrink-0" style={{ backgroundColor: swatch }} />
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
          style={{ fontSize: isDaw ? '10px' : undefined, fontWeight: 600, border: '1px solid var(--color-border-strong)', borderRadius: 'var(--radius-xs)' }}
        />
      ) : (
        <HoverTip label={editable ? `${group.name} — double-click to rename` : group.name}>
          <span
            onDoubleClick={editable ? (e) => { e.stopPropagation(); setDraftName(group.name); } : undefined}
            className={`min-w-0 flex-1 truncate text-foreground ${isDaw ? '' : 'text-xs'}`}
            style={{ fontSize: isDaw ? '10px' : undefined, fontWeight: 600, cursor: editable ? 'text' : 'default' }}
          >
            {group.name}
          </span>
        </HoverTip>
      )}
      <HoverTip label={`${soundCount} sound${soundCount === 1 ? '' : 's'}`}>
        <span className="flex-shrink-0 text-secondary-hover" style={{ fontSize: isDaw ? '8px' : '10px' }}>{soundCount}</span>
      </HoverTip>
    </div>
  );

  const mixRow = (
    <div className="flex items-center" style={{ gap: 'var(--card-space-xs)', flex: isDaw ? undefined : '0 1 45%', minWidth: 0 }}>
      <HoverTip label={muted ? 'Unmute group' : 'Mute group'}>
        <button
          type="button"
          onClick={(e) => { e.stopPropagation(); muteSolo.toggleGroupMute(groupKey); }}
          aria-label={muted ? 'Unmute group' : 'Mute group'}
          aria-pressed={muted}
          style={{
            ...MS_BUTTON_STYLE,
            backgroundColor: muted ? 'var(--color-error)' : 'var(--color-secondary-light)',
            color: muted ? 'var(--color-on-blue)' : 'var(--color-error)',
          }}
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
          style={{
            ...MS_BUTTON_STYLE,
            backgroundColor: soloed ? 'var(--color-warning)' : 'var(--color-secondary-light)',
            color: soloed ? 'var(--color-on-warning)' : 'var(--color-warning)',
          }}
        >
          S
        </button>
      </HoverTip>
      {canEdit && (
        <div className="flex-1 min-w-0" onPointerDown={(e) => e.stopPropagation()}>
          <RangeSlider
            label=""
            value={volumeDb}
            min={SCENE_GROUP_FADER.MIN_DB}
            max={SCENE_GROUP_FADER.MAX_DB}
            step={SCENE_GROUP_FADER.STEP_DB}
            unit="dB"
            precision={0}
            onChange={(db) => useAudioControlsStore.getState().setGroupVolumeDb(groupKey, db)}
            defaultValue={SCENE_GROUP_FADER.DEFAULT_DB}
            hoverText="Group level, on top of each sound's level. Double-click to reset"
          />
        </div>
      )}
    </div>
  );

  const highlighted = isHovered || isDropTarget;
  return (
    <div
      {...sceneGroupDropAttrs(usageIndex, group.id)}
      role="group"
      aria-label={`Sound group ${group.name}`}
      onMouseEnter={() => useUIStore.getState().setHoveredSceneGroupKey(groupKey)}
      onMouseLeave={() => useUIStore.getState().setHoveredSceneGroupKey(null)}
      onContextMenu={openMenu}
      style={{
        display: 'flex',
        flexDirection: isDaw ? 'column' : 'row',
        justifyContent: 'center',
        alignItems: isDaw ? 'stretch' : 'center',
        padding: 'var(--card-space-xs) var(--card-space-sm)',
        borderRadius: isDaw ? undefined : 'var(--radius-md)',
        gap: isDaw ? 'var(--card-space-xxs)' : 'var(--card-space-sm)',
        minHeight: isDaw ? DAW.GROUP_HEADER_HEIGHT : 'var(--control-height)',
        boxShadow: `inset 3px 0 0 ${swatch}`,
        backgroundColor: highlighted ? 'var(--color-primary-lighter)' : undefined,
        outline: isDropTarget ? '1px dashed var(--color-primary)' : undefined,
        ...style,
      }}
    >
      {titleRow}
      {mixRow}
      {menuAt && <NestedMenu x={menuAt.x} y={menuAt.y} items={menuItems} onClose={() => setMenuAt(null)} />}
    </div>
  );
}
