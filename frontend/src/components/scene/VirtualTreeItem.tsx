/**
 * VirtualTreeItem Component
 *
 * Individual tree item for the Speckle object explorer with virtual scrolling.
 * Adapted from Vue VirtualTreeItem.vue component.
 *
 * Features:
 * - Expandable/collapsible hierarchy
 * - Acoustic-region checkbox (selection phase)
 * - Hide/isolate buttons (normal browsing)
 * - Hover highlighting
 * - Selection support
 * - Double-click zoom
 */

'use client';

import React, { CSSProperties, useMemo } from 'react';
import { VirtualTreeItem as TreeItem, getHeaderAndSubheader, getGeometryLeafIdsFromNode } from '@/hooks/useSpeckleTree';
import { useSpeckleStore } from '@/store';
import { Checkbox } from '@/components/ui/Checkbox';
import { HoverTip } from '@/components/ui/HoverTip';
import { TreeItemAcousticControls } from '@/components/scene/TreeItemAcousticControls';
import {
  OBJECT_EXPLORER_PANEL_ACTIONS_WIDTH_PX,
  objectExplorerAcousticGridStyle,
} from '@/components/scene/objectExplorerAcousticLayout';
import type { MaterialOption } from '@/components/ui/MaterialSelect';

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
  acousticActive?: boolean;
  showScattering?: boolean;
  sortedMaterials?: MaterialOption[];
  materialColors?: Map<string, string>;
  /** Geometry-leaf union across the currently selected rows — when this row is
   *  selected, its material / scattering controls act on the whole selection. */
  selectedGeometryIds?: string[];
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
  selectedGeometryIds,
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
  const displaySubheader = item.hasChildren ? 'Layer' : subheader;
  
  // Replace "Unknown" with model filename for display
  const displayHeader = (header === 'Unknown' && modelFileName) ? modelFileName : header;

  const shouldShowDimmed = !isIsolated && hasIsolatedObjectsInGeneral;
  const opacity = isHidden || shouldShowDimmed ? 0.6 : 1;

  // Check if this specific item is selected based on its ID
  const isSelected = item.isSelected;

  const getItemBackgroundClass = (): string => {
    if (isSelected) {
      return 'bg-primary-hover/80 hover:bg-primary-hover/20 rounded-sm';
    }
    return 'bg-background hover:bg-primary-hover/50 hover:rounded-sm';
  };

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
    if (!onToggleIsolation) return;
    onToggleIsolation(objectIds);
  };

  const nameContent = (
    <div className="flex items-center gap-0.5 min-w-0">
      <div
        className="shrink-0"
        style={{ width: `${(item.indent || 0) * 0.375}rem` }}
      />
      {selectionPhase && (
        <span className="mr-0.5 shrink-0 flex items-center">
          <Checkbox
            checked={selectionChecked}
            indeterminate={selectionIndeterminate}
            onChange={() => onToggleSelection?.(item)}
            title={selectionChecked ? 'Remove from acoustic region' : 'Add to acoustic region'}
          />
        </span>
      )}
      {item.hasChildren ? (
        <button
          className="h-8 w-4 flex items-center justify-center shrink-0 text-neutral-600 hover:text-neutral-800"
          onClick={handleToggleExpansion}
        >
          <svg
            xmlns="http://www.w3.org/2000/svg"
            className="w-3 h-3 transition-transform"
            style={{
              transform: item.isExpanded ? 'rotate(90deg)' : 'rotate(0deg)',
            }}
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M9 18l6-6-6-6" />
          </svg>
        </button>
      ) : (
        <div className="w-4 shrink-0" />
      )}
      <div className="flex min-w-0 flex-col">
        <div className="flex items-center gap-1 min-w-0">
          <div
            className="truncate text-xs"
            style={{
              color: isHidden || shouldShowDimmed ? 'var(--color-secondary-hover)' : 'var(--foreground)',
            }}
          >
            {displayHeader}
          </div>
        </div>
        {displaySubheader && (
          <div className="truncate text-[10px] text-neutral-500">
            {displaySubheader}
          </div>
        )}
      </div>
    </div>
  );

  const actionButtons = (
    <>
      {!selectionPhase && !isAcousticLayerRow && !isRootNode && (
        <>
          <HoverTip label={isHidden ? 'Show' : 'Hide'}>
            <button
              className={`p-1 hover:bg-neutral-200 rounded transition-colors ${
                isHidden ? 'text-primary' : 'text-neutral-700'
              }`}
              onClick={handleToggleVisibility}
              aria-label={isHidden ? 'Show' : 'Hide'}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                className="w-4 h-4"
                viewBox="0 0 24 24"
                fill="none"
                stroke="none"
              >
                <path
                  d="M12 5c-7.633 0-9.927 6.617-9.948 6.684L1.946 12l.105.316C2.073 12.383 4.367 19 12 19s9.927-6.617 9.948-6.684l.106-.316-.105-.316C21.927 11.617 19.633 5 12 5zm0 11c-2.206 0-4-1.794-4-4s1.794-4 4-4 4 1.794 4 4-1.794 4-4 4z"
                  fill="currentColor"
                />
                <circle cx="12" cy="12" r="2" fill="currentColor" />
              </svg>
            </button>
          </HoverTip>
          {!hideIsolateButton && onToggleIsolation && (
            <HoverTip label={isIsolated ? 'Un-isolate' : 'Isolate'}>
              <button
                className={`p-1 hover:bg-neutral-200 rounded transition-colors ${
                  isIsolated ? 'text-primary' : 'text-neutral-600'
                }`}
                onClick={handleToggleIsolation}
                aria-label={isIsolated ? 'Un-isolate' : 'Isolate'}
              >
                {isIsolated ? (
                  <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="none">
                    <rect x="4" y="4" width="16" height="16" rx="2" fill="currentColor" opacity="0.3" />
                    <rect x="8" y="8" width="8" height="8" rx="1" fill="currentColor" />
                  </svg>
                ) : (
                  <svg xmlns="http://www.w3.org/2000/svg" className="w-4 h-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="4" y="4" width="16" height="16" rx="2" />
                    <rect x="8" y="8" width="8" height="8" rx="1" />
                  </svg>
                )}
              </button>
            </HoverTip>
          )}
        </>
      )}
    </>
  );

  const useAcousticGrid = acousticActive && !!sortedMaterials && !!materialColors;

  return (
    <div style={style}>
      <div
        className={`group w-full p-1 cursor-pointer text-left rounded-sm transition-colors ${getItemBackgroundClass()} ${
          useAcousticGrid ? '' : 'flex items-center justify-between'
        }`}
        style={{
          opacity,
          ...(useAcousticGrid ? objectExplorerAcousticGridStyle(showScattering) : {}),
        }}
        onClick={handleClick}
        onDoubleClick={handleDoubleClick}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <div className={useAcousticGrid ? 'min-w-0' : 'flex flex-1 items-center gap-0.5 min-w-0'}>
          {nameContent}
        </div>

        {useAcousticGrid && (
          <TreeItemAcousticControls
            geometryIds={geometryIds}
            sortedMaterials={sortedMaterials}
            materialColors={materialColors}
            showScattering={showScattering}
            isSelected={isSelected}
            selectedGeometryIds={selectedGeometryIds}
          />
        )}

        <div
          className={`flex items-center shrink-0 ${
            useAcousticGrid
              ? 'justify-end overflow-hidden'
              : `overflow-hidden group-hover:w-auto transition-all ${
                  isHidden || isIsolated || selectionPhase ? 'w-auto' : 'w-0'
                }`
          }`}
          style={useAcousticGrid ? { width: `${OBJECT_EXPLORER_PANEL_ACTIONS_WIDTH_PX}px` } : undefined}
        >
          {actionButtons}
        </div>
      </div>
    </div>
  );
}
