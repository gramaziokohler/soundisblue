'use client';

/** Sound groups in the scene panel's sound list: group order, headers, collapsed groups, moves and the card menu row. */

import { useCallback, useMemo, type ReactNode } from 'react';
import { SceneGroupHeaderControls } from '@/components/audio/SceneGroupHeaderControls';
import { useUIStore } from '@/store';
import { DAW } from '@/utils/constants';
import type { SceneGroup } from '@/types/sceneGroup';
import {
  sceneGroupChoices,
  sceneGroupColorVar,
  sceneGroupRows,
  type SceneGroupCard,
  type SceneGroupSoundCard,
} from '@/lib/audio/utils/scene-groups';
import { groupIdAfterReorder, scenePanelGroupLayout } from '@/lib/audio/utils/scene-group-layout';
import { createSceneGroupFromSounds, dropSoundsOnSceneGroupAt, moveSoundsToSceneGroup } from '@/utils/sceneGroupActions';
import type { CustomMenuItem } from '@/types/card';

/** The group's colour at a light share, over nothing: the same tint as the DAW lane of that group. */
function groupTint(groups: ReadonlyArray<SceneGroup>, groupId: string): string {
  return `color-mix(in srgb, var(${sceneGroupColorVar(groups, groupId)}) ${DAW.GROUP_TINT_PERCENT}%, transparent)`;
}

interface SoundSectionItem {
  originalIndex: number;
}

interface UseSoundSectionGroupsParams<T extends SoundSectionItem> {
  /** The scene shown (null / negative = no scene: no groups). */
  visibleParentUsageIndex: number | null | undefined;
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>;
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>;
  /** The scene's cards in card order. */
  items: T[];
  /** Editing allowed (drag-to-move onto a header). */
  canEdit: boolean;
}

interface UseSoundSectionGroupsResult<T extends SoundSectionItem> {
  /** `items` in group order (unchanged when the scene has only the Shared group). */
  items: T[];
  /** `CardSection` props; undefined when the scene shows no headers. */
  groupHeaderBefore?: (index: number) => ReactNode | null;
  isItemHidden?: (index: number) => boolean;
  onDropAt?: (fromIndex: number, clientX: number, clientY: number) => boolean;
  /** Tint (a CSS colour) of the band behind the card at a display position: its group's colour, as on the timeline. */
  rowTintAt?: (index: number) => string | undefined;
  /** Name of the group of the card at a display position; undefined when the scene shows no groups. */
  groupNameAt: (index: number) => string | undefined;
  /** Call before a reorder from `from` to `to` (display positions): a move across a boundary changes the group. */
  applyReorderGroup: (from: number, to: number) => void;
}

/**
 * Same groups, order, collapse and header controls as the DAW (`buildDawDisplayRows`): both read
 * `sceneGroupRows` and the same stores. A scene with only the Shared group shows no header (the list of before).
 *
 * Usage:
 * ```tsx
 * const groups = useSoundSectionGroups({ visibleParentUsageIndex, soundConfigs, analysisConfigs, items, canEdit });
 * <CardSection items={groups.items} groupHeaderBefore={groups.groupHeaderBefore} isItemHidden={groups.isItemHidden} />
 * ```
 */
export function useSoundSectionGroups<T extends SoundSectionItem>({
  visibleParentUsageIndex, soundConfigs, analysisConfigs, items, canEdit,
}: UseSoundSectionGroupsParams<T>): UseSoundSectionGroupsResult<T> {
  const collapsed = useUIStore((s) => s.collapsedSceneGroups);
  const usageIndex = visibleParentUsageIndex !== null && visibleParentUsageIndex !== undefined && visibleParentUsageIndex >= 0
    ? visibleParentUsageIndex : null;

  const layout = useMemo(() => {
    if (usageIndex === null) return null;
    const groupRows = sceneGroupRows(usageIndex, analysisConfigs, soundConfigs);
    if (groupRows.length <= 1) return null;
    return { ...scenePanelGroupLayout(groupRows), groups: groupRows.map((r) => r.group) };
  }, [usageIndex, analysisConfigs, soundConfigs]);

  const orderedItems = useMemo(() => {
    if (!layout) return items;
    const byIndex = new Map(items.map((item) => [item.originalIndex, item]));
    return layout.order.map((i) => byIndex.get(i)).filter((item): item is T => !!item);
  }, [layout, items]);

  const groupHeaderBefore = useCallback((index: number): ReactNode | null => {
    const headers = layout?.headersAt.get(index);
    if (!layout || !headers || usageIndex === null) return null;
    return headers.map((row) => (
      <div key={row.key} className="scene-group-band" style={{ background: groupTint(layout.groups, row.group.id) }}>
        <SceneGroupHeaderControls
          usageIndex={usageIndex}
          group={row.group}
          groups={layout.groups}
          groupKey={row.key}
          soundCount={row.cardIndices.length}
          collapsed={!!collapsed[row.key]}
          variant="panel"
        />
      </div>
    ));
  }, [layout, usageIndex, collapsed]);

  const rowTintAt = useCallback(
    (index: number) => (layout ? groupTint(layout.groups, layout.groupIdAt[index]) : undefined),
    [layout],
  );

  const groupNameAt = useCallback(
    (index: number) => layout?.groups.find((g) => g.id === layout.groupIdAt[index])?.name,
    [layout],
  );

  const isItemHidden = useCallback(
    (index: number) => !!layout && !!collapsed[layout.groupKeyAt[index]],
    [layout, collapsed],
  );

  const onDropAt = useCallback((fromIndex: number, clientX: number, clientY: number) => {
    const cardIndex = orderedItems[fromIndex]?.originalIndex;
    return cardIndex !== undefined && dropSoundsOnSceneGroupAt(clientX, clientY, [cardIndex]);
  }, [orderedItems]);

  const applyReorderGroup = useCallback((from: number, to: number) => {
    if (!layout || usageIndex === null) return;
    const cardIndex = orderedItems[from]?.originalIndex;
    const groupId = groupIdAfterReorder(layout.groupIdAt, from, to);
    if (cardIndex !== undefined && groupId !== layout.groupIdAt[from]) moveSoundsToSceneGroup([cardIndex], usageIndex, groupId);
  }, [layout, usageIndex, orderedItems]);

  return {
    items: orderedItems,
    groupHeaderBefore: layout ? groupHeaderBefore : undefined,
    isItemHidden: layout ? isItemHidden : undefined,
    onDropAt: layout && canEdit ? onDropAt : undefined,
    rowTintAt: layout ? rowTintAt : undefined,
    groupNameAt,
    applyReorderGroup,
  };
}

const GROUP_MENU_ICON = (
  <svg xmlns="http://www.w3.org/2000/svg" className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3l9 5-9 5-9-5 9-5zm-9 9l9 5 9-5M3 16l9 5 9-5" />
  </svg>
);

/** Sound card menu row "Move to group ▸": the scene's groups, then "New group"; null outside a scene. */
export function moveToGroupMenuItem(
  cardIndex: number,
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>,
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>,
): CustomMenuItem | null {
  const choices = sceneGroupChoices(cardIndex, soundConfigs, analysisConfigs);
  if (!choices) return null;
  return {
    key: 'move-to-group',
    icon: GROUP_MENU_ICON,
    label: 'Move to group',
    subItems: [
      ...choices.groups.map((group) => ({
        key: `group-${group.id}`,
        label: group.name,
        isActive: group.id === choices.currentGroupId,
        onClick: (e: React.MouseEvent) => {
          e.stopPropagation();
          moveSoundsToSceneGroup([cardIndex], choices.usageIndex, group.id);
        },
      })),
      {
        key: 'new-group',
        label: 'New group',
        onClick: (e: React.MouseEvent) => {
          e.stopPropagation();
          createSceneGroupFromSounds(choices.usageIndex, [cardIndex]);
        },
      },
    ],
  };
}
