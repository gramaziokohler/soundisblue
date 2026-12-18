/** Pure builder of the DAW trigger graph: which clip follows which (drag propagation and connection lines). */

import type { TriggerDep } from './useClipGesture';
import { scheduleEntryKey } from '@/lib/audio/orchestrate-schedule';
import { parseTriggerExpression } from '@/lib/audio/utils/trigger-ref';

/** The sound-card fields the graph reads. */
interface TriggerGraphConfig {
  orchestrateMeta?: { orchestrateId?: string; entryId: string; trigger?: { expression?: string[] } } | null;
}

/** The timeline-sound fields the graph reads. */
interface TriggerGraphSound {
  id: string;
  cardIndex?: number;
  promptIndex?: number;
}

export interface TriggerGraph {
  /** `${soundId}-${iteration}` → the clips it follows. */
  forward: Map<string, TriggerDep[]>;
  /** `${soundId}-${iteration}` → the clips that follow it. */
  reverse: Map<string, TriggerDep[]>;
}

function push(map: Map<string, TriggerDep[]>, key: string, dep: TriggerDep): void {
  const list = map.get(key);
  if (list) list.push(dep);
  else map.set(key, [dep]);
}

/**
 * Trigger links between clips. Entry ids are only unique inside one orchestration (two zone groups both have a
 * `footsteps_1`), so a reference resolves among the entries of the referencing card's own orchestrate id, keyed
 * `scheduleEntryKey(orchestrateId, entryId)` like the schedule bake.
 */
export function buildTriggerGraph(
  soundConfigs: ReadonlyArray<TriggerGraphConfig | undefined>,
  sounds: ReadonlyArray<TriggerGraphSound>,
): TriggerGraph {
  const forward = new Map<string, TriggerDep[]>();
  const reverse = new Map<string, TriggerDep[]>();
  if (!soundConfigs.length || !sounds.length) return { forward, reverse };

  const soundOfCard = (ci: number) => sounds.find((s) => (s.cardIndex ?? s.promptIndex) === ci);
  const soundByEntry = new Map<string, string>();
  const entryIdsByScope = new Map<string, Set<string>>();
  soundConfigs.forEach((config, ci) => {
    const meta = config?.orchestrateMeta;
    if (!meta) return;
    const sound = soundOfCard(ci);
    if (!sound) return;
    const scope = meta.orchestrateId ?? '';
    soundByEntry.set(scheduleEntryKey(scope, meta.entryId), sound.id);
    if (!entryIdsByScope.has(scope)) entryIdsByScope.set(scope, new Set());
    entryIdsByScope.get(scope)!.add(meta.entryId);
  });

  soundConfigs.forEach((config, ci) => {
    const meta = config?.orchestrateMeta;
    const expressions = meta?.trigger?.expression;
    if (!meta || !expressions?.length) return;
    const sound = soundOfCard(ci);
    if (!sound) return;
    const scope = meta.orchestrateId ?? '';
    const known = entryIdsByScope.get(scope) ?? new Set<string>();
    expressions.forEach((expr, i) => {
      const parsed = expr ? parseTriggerExpression(expr, known) : null;
      if (!parsed) return;
      for (const ref of parsed.refs) {
        const targetSoundId = soundByEntry.get(scheduleEntryKey(scope, ref.entryId));
        if (!targetSoundId) continue;
        push(forward, `${sound.id}-${i}`, { soundId: targetSoundId, iterationIndex: ref.iterIdx });
        push(reverse, `${targetSoundId}-${ref.iterIdx}`, { soundId: sound.id, iterationIndex: i });
      }
    });
  });
  return { forward, reverse };
}

/* ------------------------------------------------------------ connection lines */

/** Where a clip sits in the dock's scroll content (px): its left and right edges, its row's centre and half height. */
export interface TriggerClipBox {
  left: number;
  right: number;
  y: number;
  halfHeight: number;
}

/**
 * Polyline (SVG `points`) of the line from a clip to the clip that follows it. It leaves the source at its end and
 * arrives at the dependent's start, so it crosses neither clip:
 * - same row: straight from one clip's end to the other's start;
 * - the dependent starts after the source ends: out of the source's end, down (or up) half-way between the two
 *   clips, into the dependent's start;
 * - the dependent starts before the source ends: down (or up) from the source's row edge at `gap` px before the
 *   dependent, then into its start.
 */
export function triggerLinePoints(source: TriggerClipBox, dependent: TriggerClipBox, gap: number): string {
  if (source.y === dependent.y) {
    const [first, second] = source.left <= dependent.left ? [source, dependent] : [dependent, source];
    return `${first.right},${first.y} ${second.left},${second.y}`;
  }
  if (dependent.left >= source.right + gap) {
    const midX = (source.right + dependent.left) / 2;
    return `${source.right},${source.y} ${midX},${source.y} ${midX},${dependent.y} ${dependent.left},${dependent.y}`;
  }
  const dropX = dependent.left - gap;
  const edgeY = source.y + Math.sign(dependent.y - source.y) * source.halfHeight;
  return `${dropX},${edgeY} ${dropX},${dependent.y} ${dependent.left},${dependent.y}`;
}
