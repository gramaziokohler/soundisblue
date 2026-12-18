'use client';

/** DAW row of a sound-group header: one line of group controls in the sticky head column and a lane washed in the group colour. */

import { memo } from 'react';
import { SceneGroupHeaderControls } from '@/components/audio/SceneGroupHeaderControls';
import type { DAWLaneClip } from './DAWLane';
import type { SceneGroup } from '@/types/sceneGroup';
import { DAW } from '@/utils/constants';

/** One track hidden by the collapsed group. */
interface DAWCollapsedTrack {
  id: string;
  /** CSS colour of its clips (the sound category). */
  color: string;
  clips: DAWLaneClip[];
}

interface DAWGroupHeaderProps {
  usageIndex: number;
  group: SceneGroup;
  groups: SceneGroup[];
  groupKey: string;
  soundCount: number;
  collapsed: boolean;
  /** CSS colour of the group (`sceneGroupColorVar`), washed over the row. */
  zoneColor: string;
  /** Tracks hidden while collapsed: their clips are drawn as thin bars in the header's lane. Empty when expanded. */
  collapsedTracks: DAWCollapsedTrack[];
  /** Every hidden track is silent (muted / soloed out). */
  isSilenced: boolean;
  pxPerSecond: number;
  /** Timeline width (px) the lane cell spans. */
  contentWidth: number;
  /** A dragged track head is over this header. */
  isDropTarget: boolean;
}

/**
 * The bars of a collapsed group carry no `data-clip-key`: marquee selection, drag and the clip menus ignore them.
 * Excluded (ghost) clips are left out.
 */
function DAWGroupHeaderImpl({
  usageIndex, group, groups, groupKey, soundCount, collapsed, zoneColor, collapsedTracks, isSilenced,
  pxPerSecond, contentWidth, isDropTarget,
}: DAWGroupHeaderProps) {
  const height = DAW.GROUP_HEADER_HEIGHT;
  const wash = `color-mix(in srgb, ${zoneColor} ${DAW.GROUP_TINT_PERCENT}%, transparent)`;
  const band = height / Math.max(collapsedTracks.length, 1);
  const barHeight = Math.max(1, Math.min(DAW.GROUP_SUMMARY_CLIP_HEIGHT, band));
  return (
    <div style={{ display: 'flex' }}>
      <div
        // Not a marquee start (same as a track head).
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          width: `${DAW.HEAD_WIDTH}px`, height: `${height}px`, flexShrink: 0,
          position: 'sticky', left: 0, zIndex: 60, overflow: 'hidden',
          borderRight: '1px solid var(--color-border-strong)', borderBottom: '1px solid var(--color-border)',
          backgroundColor: wash,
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
          flex: 1, position: 'relative', minWidth: `${contentWidth}px`, height: `${height}px`,
          borderBottom: '1px solid var(--color-border)',
          backgroundColor: wash,
          opacity: isSilenced ? 0.5 : 1,
        }}
      >
        {collapsedTracks.map((track, ti) => track.clips.filter((c) => !c.excluded).map((clip) => (
          <div
            key={clip.clipKey}
            style={{
              position: 'absolute',
              left: `${(clip.startMs / 1000) * pxPerSecond}px`,
              width: `${Math.max(1, (clip.durationMs / 1000) * pxPerSecond)}px`,
              top: `${band * ti + (band - barHeight) / 2}px`,
              height: `${barHeight}px`,
              borderRadius: 'var(--radius-xs)',
              backgroundColor: track.color,
              pointerEvents: 'none',
            }}
          />
        )))}
      </div>
    </div>
  );
}

export const DAWGroupHeader = memo(DAWGroupHeaderImpl);
