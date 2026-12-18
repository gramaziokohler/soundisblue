/** The one-line summary of a scene's sound list: space type, sound count, timeline length. Pure. */

import { MS_PER_SECOND } from '@/utils/sceneWorkflow';
import { SCENE_PANEL_LIST } from '@/utils/constants';

const SECONDS_PER_MINUTE = 60;
const SECONDS_PAD = 2;

/** Timeline length as m:ss ("0:30", "2:05"). */
export function formatClockLength(ms: number): string {
  const total = Math.max(0, Math.round(ms / MS_PER_SECOND));
  const seconds = String(total % SECONDS_PER_MINUTE).padStart(SECONDS_PAD, '0');
  return `${Math.floor(total / SECONDS_PER_MINUTE)}:${seconds}`;
}

/**
 * "<space type> · <N> sounds · <m:ss>": a part that is unknown (no space type, no count, no length) is left out.
 * `durationMs` is the timeline length, passed only for the scene that is on the timeline.
 */
export function sceneSummaryLine(args: { spaceType: string; soundCount: number; durationMs: number | null }): string {
  const { spaceType, soundCount, durationMs } = args;
  const parts = [
    spaceType.trim(),
    soundCount > 0 ? `${soundCount} sound${soundCount !== 1 ? 's' : ''}` : '',
    durationMs !== null && durationMs > 0 ? formatClockLength(durationMs) : '',
  ];
  return parts.filter(Boolean).join(SCENE_PANEL_LIST.SUMMARY_SEPARATOR);
}
