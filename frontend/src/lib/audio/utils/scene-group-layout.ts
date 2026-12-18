/**
 * Display order of a scene's sound groups: the DAW rows (headers, tracks, summary lanes) and the scene panel's card
 * order with its headers. Pure; both UIs read `sceneGroupRows`, so they always agree.
 */

import { sceneGroupRows, type SceneGroupCard, type SceneGroupRow, type SceneGroupSoundCard } from '@/lib/audio/utils/scene-groups';
import type { SceneGroup } from '@/types/sceneGroup';

/* ------------------------------------------------------------ DAW rows */

/** Category order of the DAW tracks inside a group: beds, then events, then speech; others last. */
const DAW_CATEGORY_ORDER = ['background', 'sound_event', 'speech'];
const UNKNOWN_CATEGORY_RANK = DAW_CATEGORY_ORDER.length;

/** What the DAW sorts a track by: its category and its card. */
export interface DawTrackSortKey {
  category?: string;
  cardIndex?: number;
}

/** Today's DAW track order: category (`DAW_CATEGORY_ORDER`), then card index. */
function compareDawTracks(a: DawTrackSortKey, b: DawTrackSortKey): number {
  const rank = (k: DawTrackSortKey) => {
    const i = DAW_CATEGORY_ORDER.indexOf(k.category ?? '');
    return i < 0 ? UNKNOWN_CATEGORY_RANK : i;
  };
  return rank(a) - rank(b) || (a.cardIndex ?? 0) - (b.cardIndex ?? 0);
}

/** One row of the DAW below the ruler; `rowTop` is its offset (px) from the first row. */
export type DawDisplayRow<T> =
  | {
      kind: 'header';
      key: string;
      group: SceneGroup;
      /** Every group of the scene (colour slot), in display order. */
      groups: SceneGroup[];
      usageIndex: number;
      /** Sound cards of the group (the same count the scene panel shows). */
      soundCount: number;
      collapsed: boolean;
      rowTop: number;
      height: number;
    }
  | { kind: 'track'; row: T; groupKey: string | null; rowTop: number; height: number }
  | { kind: 'summary'; key: string; rows: T[]; rowTop: number; height: number };

export interface DawDisplayLayout {
  trackHeight: number;
  headerHeight: number;
  summaryHeight: number;
  /** Collapsed group keys (`uiStore.collapsedSceneGroups`). */
  collapsed: Readonly<Record<string, true>>;
}

/**
 * The DAW's rows: per scene (ascending card index) its groups in `sceneGroupRows` order, each a header then its
 * tracks in `compareDawTracks` order, or a header and one summary lane when collapsed. A scene with only the
 * Shared group gets no header (the flat list of before groups). Tracks outside any scene come last.
 */
export function buildDawDisplayRows<T>(
  tracks: readonly T[],
  sortKeyOf: (track: T) => DawTrackSortKey,
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>,
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>,
  layout: DawDisplayLayout,
): { rows: DawDisplayRow<T>[]; totalHeight: number } {
  const sorted = [...tracks].sort((a, b) => compareDawTracks(sortKeyOf(a), sortKeyOf(b)));
  const byScene = new Map<number, T[]>();
  const loose: T[] = [];
  for (const track of sorted) {
    const cardIndex = sortKeyOf(track).cardIndex;
    const usageIndex = cardIndex === undefined ? undefined : soundConfigs[cardIndex]?.parentUsageOriginalIndex;
    if (usageIndex === undefined || usageIndex < 0 || !analysisConfigs[usageIndex]) { loose.push(track); continue; }
    byScene.set(usageIndex, [...(byScene.get(usageIndex) ?? []), track]);
  }

  const rows: DawDisplayRow<T>[] = [];
  let top = 0;
  const pushTracks = (list: T[], groupKey: string | null) => {
    for (const row of list) {
      rows.push({ kind: 'track', row, groupKey, rowTop: top, height: layout.trackHeight });
      top += layout.trackHeight;
    }
  };

  for (const usageIndex of [...byScene.keys()].sort((a, b) => a - b)) {
    const sceneTracks = byScene.get(usageIndex) ?? [];
    const groupRows = sceneGroupRows(usageIndex, analysisConfigs, soundConfigs);
    if (groupRows.length === 1) { pushTracks(sceneTracks, groupRows[0].key); continue; }
    const groups = groupRows.map((g) => g.group);
    for (const groupRow of groupRows) {
      const members = new Set(groupRow.cardIndices);
      const groupTracks = sceneTracks.filter((t) => members.has(sortKeyOf(t).cardIndex ?? -1));
      const collapsed = !!layout.collapsed[groupRow.key];
      rows.push({
        kind: 'header', key: groupRow.key, group: groupRow.group, groups, usageIndex,
        soundCount: groupRow.cardIndices.length, collapsed, rowTop: top, height: layout.headerHeight,
      });
      top += layout.headerHeight;
      if (!collapsed) { pushTracks(groupTracks, groupRow.key); continue; }
      if (groupTracks.length === 0) continue;
      rows.push({ kind: 'summary', key: groupRow.key, rows: groupTracks, rowTop: top, height: layout.summaryHeight });
      top += layout.summaryHeight;
    }
  }
  pushTracks(loose, null);
  return { rows, totalHeight: top };
}

/* ------------------------------------------------------ scene panel order */

/** Sound cards of a scene panel ordered by group, with where each group header goes. */
export interface ScenePanelGroupLayout {
  /** Card indices in display order. */
  order: number[];
  /** Group key of each displayed card (same positions as `order`). */
  groupKeyAt: string[];
  /** Group id of each displayed card. */
  groupIdAt: string[];
  /** Headers to draw before the card at a position (an empty group sits with the next one; `order.length` = after the last card). */
  headersAt: Map<number, SceneGroupRow[]>;
}

export function scenePanelGroupLayout(groupRows: ReadonlyArray<SceneGroupRow>): ScenePanelGroupLayout {
  const layout: ScenePanelGroupLayout = { order: [], groupKeyAt: [], groupIdAt: [], headersAt: new Map() };
  for (const row of groupRows) {
    const at = layout.order.length;
    layout.headersAt.set(at, [...(layout.headersAt.get(at) ?? []), row]);
    for (const cardIndex of row.cardIndices) {
      layout.order.push(cardIndex);
      layout.groupKeyAt.push(row.key);
      layout.groupIdAt.push(row.group.id);
    }
  }
  return layout;
}

/**
 * Group a card joins when a drag moves it from display position `from` to `to` (positions after the move):
 * the group of the card now right above it, or of the card below when it lands on top.
 */
export function groupIdAfterReorder(groupIdAt: ReadonlyArray<string>, from: number, to: number): string {
  const rest = groupIdAt.filter((_, i) => i !== from);
  return rest[to - 1] ?? rest[to] ?? groupIdAt[from];
}
