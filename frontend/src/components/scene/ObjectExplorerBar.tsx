/**
 * ObjectExplorerBar
 *
 * The one bar under the Object Explorer tree. It shows, in this order of priority:
 * 1. while the acoustic region is being picked: progress, Cancel and Confirm;
 * 2. while rows are selected in material-assignment mode: the material and
 *    scattering editor for the whole selection;
 * 3. otherwise: status (unassigned, hidden, isolated) and "Edit region".
 *
 * Every count is in objects: one Brep, mesh or BIM element is one object, whatever
 * the number of geometry ids or mesh faces behind it (`getGeometryUnitIdsFromNode`).
 */

'use client';

import { Pencil, TriangleAlert, X } from 'lucide-react';
import { useAcousticMaterialStore } from '@/store';
import { Badge } from '@/components/ui/Badge';
import { HoverTip } from '@/components/ui/HoverTip';
import { IconButton } from '@/components/ui/IconButton';
import { MaterialSelect, type MaterialOption } from '@/components/ui/MaterialSelect';
import { NumberField } from '@/components/ui/NumberField';
import { ProgressBar } from '@/components/ui/ProgressBar';
import { OBJECT_EXPLORER_SCATTERING_FIELD_CH } from '@/components/scene/objectExplorerAcousticLayout';
import { OBJECT_EXPLORER_PANEL_ID } from '@/components/layout/sidebar/acoustics/openMaterialsExplorer';
import { useAcousticAssignmentSummary } from '@/components/scene/useAcousticAssignmentSummary';
import { useCanEdit } from '@/hooks/useCanEdit';
import {
  MATERIAL_SELECT,
  PYROOMACOUSTICS_DEFAULT_SCATTERING,
  PYROOMACOUSTICS_SCATTERING_MIN,
  PYROOMACOUSTICS_SCATTERING_MAX,
} from '@/utils/constants';

const MUTED_STYLE = { color: 'var(--color-secondary-hover)' } as const;
/** Inline width override: the footer button classes are full-width by default. */
const AUTO_WIDTH_STYLE = { width: 'auto' } as const;

/** The floating panel the explorer lives in: the material picker opens beside it, not over the tree. */
const getExplorerPanel = () => document.getElementById(OBJECT_EXPLORER_PANEL_ID);

interface PickingBarProps {
  pickedObjects: number;
  totalObjects: number;
  /** False while nothing is picked. */
  canConfirm: boolean;
  onCancel: () => void;
  onConfirm: () => void;
}

function PickingBar({ pickedObjects, totalObjects, canConfirm, onCancel, onConfirm }: PickingBarProps) {
  return (
    <div className="flex flex-col gap-1">
      <ProgressBar
        value={totalObjects > 0 ? pickedObjects / totalObjects : 0}
        label="Objects picked for the acoustic region"
      />
      <div className="flex items-center gap-1">
        <span className="text-[11px] min-w-0 truncate" style={MUTED_STYLE}>
          {pickedObjects} / {totalObjects} objects
        </span>
        <span className="flex-1" />
        <HoverTip label="Keep the region that was assigned before, if any">
          <button type="button" className="btn-secondary" style={AUTO_WIDTH_STYLE} onClick={onCancel}>
            Cancel
          </button>
        </HoverTip>
        <button
          type="button"
          className="btn-primary"
          style={AUTO_WIDTH_STYLE}
          disabled={!canConfirm}
          onClick={onConfirm}
        >
          Confirm
        </button>
      </div>
    </div>
  );
}

interface SelectionEditorBarProps {
  /** Objects in the selection (a selected layer counts every object under it). */
  objectCount: number;
  /** Every geometry id of the selection: what an edit is written to. */
  geometryIds: string[];
  materials: MaterialOption[];
  materialColors: Map<string, string>;
  showScattering: boolean;
  onClearSelection: () => void;
}

function SelectionEditorBar({ objectCount, geometryIds, materials, materialColors, showScattering, onClearSelection }: SelectionEditorBarProps) {
  const assignMaterialToObjects = useAcousticMaterialStore((s) => s.assignMaterialToObjects);
  const assignScatteringToObjects = useAcousticMaterialStore((s) => s.assignScatteringToObjects);
  const { commonMaterialId, isMixed, commonScattering } = useAcousticAssignmentSummary(geometryIds);

  return (
    <div className="flex items-center gap-1" style={{ minHeight: 'var(--action-height)' }}>
      <span className="text-xs font-medium shrink-0" style={{ color: 'var(--color-blue-text)' }}>
        {objectCount} {objectCount === 1 ? 'object' : 'objects'} selected
      </span>
      <span className="flex-1" />
      <MaterialSelect
        value={commonMaterialId || ''}
        onChange={(materialId) => assignMaterialToObjects(geometryIds, materialId)}
        materials={materials}
        materialColors={materialColors}
        placeholder={isMixed ? '(mixed)' : MATERIAL_SELECT.PLACEHOLDER_LABEL}
        clearLabel={commonMaterialId || isMixed ? MATERIAL_SELECT.UNASSIGN_LABEL : MATERIAL_SELECT.PLACEHOLDER_LABEL}
        isMixed={isMixed}
        allowCustom
        variant="explorer"
        menuBeside={getExplorerPanel}
      />
      {showScattering && (
        <NumberField
          value={commonScattering}
          precision={2}
          placeholder="mix"
          title="Scattering coefficient (0–1)"
          containerStyle={{ width: `${OBJECT_EXPLORER_SCATTERING_FIELD_CH}ch` }}
          onCommit={(v) => {
            const next = v === null
              ? PYROOMACOUSTICS_DEFAULT_SCATTERING
              : Math.min(PYROOMACOUSTICS_SCATTERING_MAX, Math.max(PYROOMACOUSTICS_SCATTERING_MIN, v));
            assignScatteringToObjects(geometryIds, next);
          }}
        />
      )}
      <IconButton icon={<X />} label="Clear selection" onClick={onClearSelection} />
    </div>
  );
}

interface StatusBarProps {
  /** Objects of the acoustic region; counted for "N unassigned" when `showUnassigned`. */
  regionObjectIds: string[];
  showUnassigned: boolean;
  hiddenCount: number;
  isolatedCount: number;
  onEditRegion?: () => void;
  editRegionWarning: boolean;
}

function StatusBar({ regionObjectIds, showUnassigned, hiddenCount, isolatedCount, onEditRegion, editRegionWarning }: StatusBarProps) {
  const { unassignedCount } = useAcousticAssignmentSummary(regionObjectIds);
  const total = regionObjectIds.length;

  if (!showUnassigned && hiddenCount === 0 && isolatedCount === 0 && !onEditRegion) return null;

  return (
    <div className="flex items-center gap-1" style={{ minHeight: 'var(--control-height)' }}>
      {showUnassigned && (
        <span className="flex items-center gap-1 text-[11px] min-w-0" style={MUTED_STYLE}>
          {unassignedCount > 0 && (
            <span
              className="shrink-0 rounded-full"
              style={{ width: 6, height: 6, backgroundColor: 'var(--color-accent)' }}
              aria-hidden
            />
          )}
          <span className="truncate">
            {unassignedCount > 0 ? `${unassignedCount} of ${total} unassigned` : `All ${total} objects assigned`}
          </span>
        </span>
      )}
      {hiddenCount > 0 && <Badge variant="neutral">{hiddenCount} hidden</Badge>}
      {isolatedCount > 0 && <Badge variant="info">{isolatedCount} isolated</Badge>}
      <span className="flex-1" />
      {onEditRegion && (
        <HoverTip
          label={editRegionWarning
            ? 'This simulation was generated with a different acoustic region. Click to restore it'
            : 'Pick the surfaces of the acoustic region again'}
        >
          <button
            type="button"
            className="flex items-center gap-1 shrink-0 text-[11px] font-medium hover:underline"
            style={{ color: 'var(--color-blue-text)', height: 'var(--chip-height)' }}
            onClick={onEditRegion}
          >
            {editRegionWarning
              ? <TriangleAlert size={12} strokeWidth={2.5} style={{ color: 'var(--color-warning)' }} aria-hidden />
              : <Pencil size={12} strokeWidth={2.5} aria-hidden />}
            Edit region
          </button>
        </HoverTip>
      )}
    </div>
  );
}

export interface ObjectExplorerBarProps {
  /** True while the acoustic region is being picked. */
  picking: boolean;
  pickedObjects: number;
  totalObjects: number;
  canConfirmPick: boolean;
  onCancelPick: () => void;
  onConfirmPick: () => void;
  /** True when materials can be assigned (acoustic card active, region defined). */
  assignmentActive: boolean;
  showScattering: boolean;
  materials: MaterialOption[];
  materialColors: Map<string, string>;
  /** Objects in the row selection, for the editor's "N objects selected". */
  selectedObjectCount: number;
  /** Geometry-leaf union of the selected rows: what an edit in the bar applies to. */
  selectedGeometryIds: string[];
  onClearSelection: () => void;
  /** Object ids of the acoustic region. */
  regionObjectIds: string[];
  hiddenCount: number;
  isolatedCount: number;
  /** Starts a new pick of the acoustic region. Omit to hide the button. */
  onEditRegion?: () => void;
  /** The active simulation was generated with another region. */
  editRegionWarning?: boolean;
}

export function ObjectExplorerBar({
  picking,
  pickedObjects,
  totalObjects,
  canConfirmPick,
  onCancelPick,
  onConfirmPick,
  assignmentActive,
  showScattering,
  materials,
  materialColors,
  selectedObjectCount,
  selectedGeometryIds,
  onClearSelection,
  regionObjectIds,
  hiddenCount,
  isolatedCount,
  onEditRegion,
  editRegionWarning = false,
}: ObjectExplorerBarProps) {
  // Share view: materials are shown, never assigned, and the region is never edited.
  const canEdit = useCanEdit();

  if (picking) {
    return (
      <PickingBar
        pickedObjects={pickedObjects}
        totalObjects={totalObjects}
        canConfirm={canConfirmPick}
        onCancel={onCancelPick}
        onConfirm={onConfirmPick}
      />
    );
  }

  if (canEdit && assignmentActive && selectedGeometryIds.length > 0) {
    return (
      <SelectionEditorBar
        objectCount={selectedObjectCount}
        geometryIds={selectedGeometryIds}
        materials={materials}
        materialColors={materialColors}
        showScattering={showScattering}
        onClearSelection={onClearSelection}
      />
    );
  }

  return (
    <StatusBar
      regionObjectIds={regionObjectIds}
      showUnassigned={assignmentActive}
      hiddenCount={hiddenCount}
      isolatedCount={isolatedCount}
      onEditRegion={canEdit ? onEditRegion : undefined}
      editRegionWarning={editRegionWarning}
    />
  );
}
