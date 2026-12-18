'use client';

/** DAW row of a sound-group header: the group controls in the sticky head column and a tinted lane across the timeline. */

import { memo } from 'react';
import { SceneGroupHeaderControls } from '@/components/audio/SceneGroupHeaderControls';
import { sceneGroupColorVar } from '@/lib/audio/utils/scene-groups';
import type { SceneGroup } from '@/types/sceneGroup';
import { DAW } from '@/utils/constants';

interface DAWGroupHeaderProps {
  usageIndex: number;
  group: SceneGroup;
  groups: SceneGroup[];
  groupKey: string;
  soundCount: number;
  collapsed: boolean;
  /** Timeline width (px) the lane cell spans. */
  contentWidth: number;
  /** A dragged track head is over this header. */
  isDropTarget: boolean;
}

function DAWGroupHeaderImpl({
  usageIndex, group, groups, groupKey, soundCount, collapsed, contentWidth, isDropTarget,
}: DAWGroupHeaderProps) {
  const swatch = `var(${sceneGroupColorVar(groups, group.id)})`;
  return (
    <div style={{ display: 'flex' }}>
      <div
        // Not a marquee start (same as a track head).
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          width: `${DAW.HEAD_WIDTH}px`, height: `${DAW.GROUP_HEADER_HEIGHT}px`, flexShrink: 0,
          position: 'sticky', left: 0, zIndex: 60, overflow: 'hidden',
          borderRight: '1px solid var(--color-border-strong)', borderBottom: '1px solid var(--color-border-strong)',
        }}
      >
        {/* Frosted backdrop, like the track heads: clips scrolling behind the sticky column stay hidden. */}
        <div
          aria-hidden="true"
          className="backdrop-blur-lg backdrop-saturate-150"
          style={{ position: 'absolute', inset: 0, zIndex: -1, pointerEvents: 'none' }}
        />
        <SceneGroupHeaderControls
          usageIndex={usageIndex}
          group={group}
          groups={groups}
          groupKey={groupKey}
          soundCount={soundCount}
          collapsed={collapsed}
          variant="daw"
          isDropTarget={isDropTarget}
          style={{ height: '100%' }}
        />
      </div>
      <div
        aria-hidden="true"
        style={{
          flex: 1, minWidth: `${contentWidth}px`, height: `${DAW.GROUP_HEADER_HEIGHT}px`,
          borderBottom: '1px solid var(--color-border-strong)',
          backgroundColor: `color-mix(in srgb, ${swatch} 8%, transparent)`,
        }}
      />
    </div>
  );
}

export const DAWGroupHeader = memo(DAWGroupHeaderImpl);
