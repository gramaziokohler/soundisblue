/**
 * VirtualTreeItem Component
 *
 * Individual tree item for the Speckle object explorer with virtual scrolling.
 * Adapted from Vue VirtualTreeItem.vue component. One line per row
 * (`UI_RIGHT_SIDEBAR.TREE_ITEM_HEIGHT`).
 *
 * Features:
 * - Expandable/collapsible hierarchy
 * - Acoustic-region checkbox (selection phase)
 * - Hide/isolate buttons (normal browsing), shown on hover or while on
 * - Read-only acoustic material (material-assignment mode; edited in the explorer's bottom bar)
 * - Hover highlighting
 * - Selection support
 * - Double-click zoom
 */

'use client';

import React, { CSSProperties, useMemo } from 'react';
import { ChevronRight, Eye, EyeOff, Focus } from 'lucide-react';
import { VirtualTreeItem as TreeItem, getHeaderAndSubheader, getGeometryLeafIdsFromNode } from '@/hooks/useSpeckleTree';
import { useSpeckleStore } from '@/store';
import { Checkbox } from '@/components/ui/Checkbox';
import { IconButton } from '@/components/ui/IconButton';
import { TreeItemMaterialLabel } from '@/components/scene/TreeItemMaterialLabel';
import type { MaterialOption } from '@/components/ui/MaterialSelect';

/** Indent per tree level (px). */
const INDENT_STEP_PX = 12;
/** Width of the expand chevron, and of the gap that replaces it on a leaf (px). */
const CHEVRON_WIDTH_PX = 16;
/** Share of the row taken by the material column in material-assignment mode. */
const MATERIAL_COLUMN_WIDTH = '48%';

interface VirtualTreeItemProps {
  item: TreeItem;
  /** Geometry leaf ids of this row (cached by the parent). Computed here if omitted. */
  geometryIds?: string[];
  style?: CSSProperties;
  isHidden: boolean;
  isIsolated: boolean;
  hasIsolatedObjectsInGeneral: boolean;
  onToggleExpansion: (itemId: string) => void;
  onItemClick: (item: TreeItem, event: React.MouseEvent) => void;
  onItemDoubleClick: (objectId: string) => void;
  onMouseEnter: (objectIds: string[]) => void;
  onMouseLeave: (objectIds: string[]) => void;
  onToggleVisibility: (objectIds: string[]) => void;
  onToggleIsolation?: (objectIds: string[]) => void;
  /** Material-assignment mode: the row shows its material instead of its type. */
  acousticActive?: boolean;
  showScattering?: boolean;
  sortedMaterials?: MaterialOption[];
  materialColors?: Map<string, string>;
  /** When true, do not render the isolate/hide buttons (acoustic mode, selection phase). */
  hideIsolateButton?: boolean;
  /** True while the acoustic-region selection phase is active — renders a checkbox and hides hide/isolate. */
  selectionPhase?: boolean;
  /** Tri-state state for the acoustic-region checkbox. */
  selectionChecked?: boolean;
  selectionIndeterminate?: boolean;
  /** Toggle this row's membership in the acoustic region. */
  onToggleSelection?: (item: TreeItem) => void;
  /** When true, this row IS (part of) the defined acoustic region — suppress its action buttons. */
  isAcousticLayerRow?: boolean;
}

export function VirtualTreeItem({
  item,
  geometryIds: geometryIdsProp,
  style,
  isHidden,
  isIsolated,
  hasIsolatedObjectsInGeneral,
  onToggleExpansion,
  onItemClick,
  onItemDoubleClick,
  onMouseEnter,
  onMouseLeave,
  onToggleVisibility,
  onToggleIsolation,
  acousticActive = false,
  showScattering = false,
  sortedMaterials,
  materialColors,
  hideIsolateButton,
  selectionPhase = false,
  selectionChecked = false,
  selectionIndeterminate = false,
  onToggleSelection,
  isAcousticLayerRow,
}: VirtualTreeItemProps) {
  const modelFileName = useSpeckleStore((s) => s.modelFileName);
  const rawSpeckleData = item.data.raw;
  // Prefer the parent's cached ids (world-tree-index); compute only as a fallback.
  const geometryIds = useMemo(
    () => geometryIdsProp ?? getGeometryLeafIdsFromNode(item.data),
    [geometryIdsProp, item.data],
  );
  // Hide/isolate/hover must key off the actual renderable geometry leaf ids
  // (same ids the ObjectExplorer uses for isHidden/isIsolated state and the
  // acoustic-mode explorer-hide tracking). A group/layer row's own raw id is
  // NOT a renderable object id, so using it here would silently no-op.
  const objectIds = geometryIds;
  const isRootNode = item.indent === 0;
  const { header, subheader } = getHeaderAndSubheader(rawSpeckleData, modelFileName, isRootNode);
  // A row with children reads as a layer from its chevron; only leaves name their type.
  const displayType = item.hasChildren ? null : subheader;

  // Replace "Unknown" with model filename for display
  const displayHeader = (header === 'Unknown' && modelFileName) ? modelFileName : header;

  const isMuted = isHidden || (!isIsolated && hasIsolatedObjectsInGeneral);

  // Check if this specific item is selected based on its ID
  const isSelected = item.isSelected;

  const handleClick = (e: React.MouseEvent) => {
    onItemClick(item, e);
  };

  const handleDoubleClick = () => {
    if (rawSpeckleData?.id) {
      onItemDoubleClick(rawSpeckleData.id);
    }
  };

  const handleMouseEnter = () => {
    onMouseEnter(objectIds);
  };

  const handleMouseLeave = () => {
    onMouseLeave(objectIds);
  };

  const handleToggleExpansion = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleExpansion(item.id);
  };

  const handleToggleVisibility = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleVisibility(objectIds);
  };

  const handleToggleIsolation = (e: React.MouseEvent) => {
    e.stopPropagation();
    onToggleIsolation?.(objectIds);
  };

  // The root row spans the whole region: its summary is the bar's "N unassigned", not a label.
  const showMaterial = acousticActive && !!sortedMaterials && !!materialColors;
  const showActions = !selectionPhase && !isAcousticLayerRow && !isRootNode;
  const actionCount = !hideIsolateButton && onToggleIsolation ? 2 : 1;
  const nameColor = isSelected
    ? 'var(--color-blue-text)'
    : isMuted ? 'var(--color-secondary-hover)' : 'var(--foreground)';

  return (
    <div style={style}>
      <div
        className={`group flex items-center gap-1 w-full h-full px-1 cursor-pointer text-left transition-colors ${
          isSelected ? '' : 'hover:bg-field-hover'
        }`}
        style={{
          opacity: isMuted ? 0.6 : 1,
          borderRadius: 'var(--radius-sm)',
          // Selection that is not a result: the soft blue, never the solid one.
          backgroundColor: isSelected ? 'var(--blue-glass-soft)' : undefined,
        }}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <span className="shrink-0" style={{ width: `${(item.indent || 0) * INDENT_STEP_PX}px` }} />
        {selectionPhase && (
          <span className="shrink-0 flex items-center">
            <Checkbox
              checked={selectionChecked}
              indeterminate={selectionIndeterminate}
              onChange={() => onToggleSelection?.(item)}
              title={selectionChecked ? 'Remove from acoustic region' : 'Add to acoustic region'}
              size={14}
            />
          </span>
        )}
        {item.hasChildren ? (
          <button
            type="button"
            className="shrink-0 flex items-center justify-center"
            style={{ width: CHEVRON_WIDTH_PX, height: 'var(--chip-height)', color: 'var(--color-secondary-hover)' }}
            onClick={handleToggleExpansion}
            aria-label={item.isExpanded ? 'Collapse' : 'Expand'}
            aria-expanded={item.isExpanded}
          >
            <ChevronRight
              size={12}
              strokeWidth={2.5}
              className="transition-transform"
              style={{ transform: item.isExpanded ? 'rotate(90deg)' : undefined }}
            />
          </button>
        ) : (
          <span className="shrink-0" style={{ width: CHEVRON_WIDTH_PX }} />
        )}

        <span
          className={`flex-1 min-w-0 truncate text-xs ${item.hasChildren ? 'font-medium' : ''}`}
          style={{ color: nameColor }}
        >
          {displayHeader}
        </span>

        {showMaterial ? (
          // A fixed column, so swatches and scattering values line up down the tree.
          <span className="flex min-w-0" style={{ flex: `0 0 ${MATERIAL_COLUMN_WIDTH}` }}>
            {!isRootNode && (
              <TreeItemMaterialLabel
                geometryIds={geometryIds}
                materials={sortedMaterials}
                materialColors={materialColors}
                showScattering={showScattering}
              />
            )}
          </span>
        ) : displayType && (
          <span
            className="shrink min-w-0 truncate text-[11px]"
            style={{ maxWidth: '40%', color: 'var(--color-text-3)' }}
          >
            {displayType}
          </span>
        )}

        {/* The slot keeps its width on every row (also rows without actions), so the columns
            before it line up and nothing shifts on hover; visible on hover, on focus or while on. */}
        {!selectionPhase && !showActions && (
          <span className="shrink-0" style={{ width: `calc(var(--chip-height) * ${actionCount})` }} />
        )}
        {showActions && (
          <span
            className={`flex items-center shrink-0 ${
              isHidden || isIsolated ? '' : 'invisible group-hover:visible group-focus-within:visible'
            }`}
          >
            <IconButton
              icon={isHidden ? <EyeOff /> : <Eye />}
              label={isHidden ? 'Show' : 'Hide'}
              active={isHidden}
              onClick={handleToggleVisibility}
            />
            {!hideIsolateButton && onToggleIsolation && (
              <IconButton
                icon={<Focus />}
                label={isIsolated ? 'Un-isolate' : 'Isolate'}
                active={isIsolated}
                onClick={handleToggleIsolation}
              />
            )}
          </span>
        )}
      </div>
    </div>
  );
}
