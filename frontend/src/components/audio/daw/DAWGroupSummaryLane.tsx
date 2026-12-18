'use client';

/** Read-only DAW lane of a collapsed sound group: every clip of the group drawn as a thin bar, one band per track. */

import { memo } from 'react';
import type { DAWLaneClip } from './DAWLane';
import { DAW } from '@/utils/constants';

/** One hidden track of the group. */
interface DAWSummaryTrack {
  id: string;
  color: string;
  clips: DAWLaneClip[];
}

interface DAWGroupSummaryLaneProps {
  tracks: DAWSummaryTrack[];
  pxPerSecond: number;
  /** Timeline width (px) the lane spans. */
  contentWidth: number;
  /** Every track of the group is silent (muted / soloed out). */
  isSilenced: boolean;
}

/**
 * The bars carry no `data-clip-key`: marquee selection, drag and the clip menus ignore them.
 * Excluded (ghost) clips are left out.
 */
function DAWGroupSummaryLaneImpl({ tracks, pxPerSecond, contentWidth, isSilenced }: DAWGroupSummaryLaneProps) {
  const height = DAW.GROUP_SUMMARY_HEIGHT;
  const band = height / Math.max(tracks.length, 1);
  const barHeight = Math.max(1, Math.min(DAW.GROUP_SUMMARY_CLIP_HEIGHT, band));
  const clipCount = tracks.reduce((n, t) => n + t.clips.filter((c) => !c.excluded).length, 0);
  return (
    <div style={{ display: 'flex' }}>
      <div
        onPointerDown={(e) => e.stopPropagation()}
        style={{
          width: `${DAW.HEAD_WIDTH}px`, height: `${height}px`, flexShrink: 0,
          position: 'sticky', left: 0, zIndex: 60, overflow: 'hidden',
          display: 'flex', alignItems: 'center', padding: '0 var(--card-space-sm)',
          borderRight: '1px solid var(--color-border-strong)', borderBottom: '1px solid var(--color-border)',
          fontSize: '8px', color: 'var(--color-secondary-hover)', whiteSpace: 'nowrap',
        }}
      >
        <div
          aria-hidden="true"
          className="backdrop-blur-lg backdrop-saturate-150"
          style={{ position: 'absolute', inset: 0, zIndex: -1, pointerEvents: 'none' }}
        />
        {tracks.length} track{tracks.length === 1 ? '' : 's'} · {clipCount} clip{clipCount === 1 ? '' : 's'}
      </div>
      <div
        style={{
          flex: 1, position: 'relative', minWidth: `${contentWidth}px`, height: `${height}px`,
          borderBottom: '1px solid var(--color-border)',
          backgroundColor: isSilenced ? 'var(--color-daw-silenced-lane)' : 'transparent',
          opacity: isSilenced ? 0.5 : 1,
        }}
      >
        {tracks.map((track, ti) => track.clips.filter((c) => !c.excluded).map((clip) => (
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

export const DAWGroupSummaryLane = memo(DAWGroupSummaryLaneImpl);
