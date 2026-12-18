/**
 * When a sound plays on the scene timeline, and where it is.
 *
 * A sound plays in intervals [start, end) of the scene (seconds): its explicit iterations
 * (baked schedule or authored times) with their own durations, or the loop the timeline
 * derives from its interval (gap after each play; 0 = back to back). From them: how long it
 * plays, its share of the scene (an LAeq over the scene weights each sound by it), and how
 * long two sounds play together (the noise a talker hears is weighted by that overlap).
 * Pure functions only.
 */

type Vec3 = readonly [number, number, number];

/** A time span [start, end) in seconds, start < end. */
export type Interval = readonly [number, number];

/** Sorted intervals with every overlap or contact merged. */
function merged(intervals: Interval[]): Interval[] {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [start, end] of sorted) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/**
 * Intervals a sound plays inside [0, sceneSec): explicit start times with their durations
 * (`iterationDurationsSec[i]`, else `durationSec`), clipped to the scene, or — without
 * starts — a loop from 0 that waits `intervalSec` after each play. Sorted and merged.
 */
export function soundIntervals(
  sceneSec: number,
  durationSec: number,
  startsSec: ReadonlyArray<number> | undefined,
  iterationDurationsSec: ReadonlyArray<number> | undefined,
  intervalSec: number,
): Interval[] {
  if (sceneSec <= 0 || durationSec <= 0) return [];
  const spans: Interval[] = [];
  if (startsSec?.length) {
    startsSec.forEach((start, i) => {
      if (start < 0 || start >= sceneSec) return;
      const own = iterationDurationsSec?.[i];
      const dur = own && own > 0 ? own : durationSec;
      spans.push([start, Math.min(start + dur, sceneSec)]);
    });
  } else {
    const period = durationSec + Math.max(0, intervalSec);
    for (let start = 0; start < sceneSec; start += period) {
      spans.push([start, Math.min(start + durationSec, sceneSec)]);
    }
  }
  return merged(spans);
}

/** Total length of intervals, in seconds. */
function totalSeconds(intervals: ReadonlyArray<Interval>): number {
  return intervals.reduce((sum, [start, end]) => sum + (end - start), 0);
}

/** Seconds a sound plays inside the scene (see `soundIntervals`). */
export function activeSeconds(
  sceneSec: number,
  durationSec: number,
  startsSec: ReadonlyArray<number> | undefined,
  iterationDurationsSec: ReadonlyArray<number> | undefined,
  intervalSec: number,
): number {
  return totalSeconds(soundIntervals(sceneSec, durationSec, startsSec, iterationDurationsSec, intervalSec));
}

/** Share of the scene (0-1) a sound with these merged intervals plays. */
export function sceneShare(intervals: ReadonlyArray<Interval>, sceneSec: number): number {
  if (sceneSec <= 0) return 0;
  return Math.min(1, totalSeconds(intervals) / sceneSec);
}

/** Seconds two sounds play at the same time (their merged interval lists). */
export function overlapSeconds(a: ReadonlyArray<Interval>, b: ReadonlyArray<Interval>): number {
  let total = 0;
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    const start = Math.max(a[i][0], b[j][0]);
    const end = Math.min(a[i][1], b[j][1]);
    if (end > start) total += end - start;
    if (a[i][1] < b[j][1]) i += 1;
    else j += 1;
  }
  return total;
}

/** Euclidean distance, or null when either point is missing. */
export function distanceBetween(a: Vec3 | null | undefined, b: Vec3 | null | undefined): number | null {
  if (!a || !b || a.length < 3 || b.length < 3) return null;
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}
