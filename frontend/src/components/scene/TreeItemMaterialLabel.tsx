/**
 * TreeItemMaterialLabel
 *
 * Read-only acoustic material (and scattering) of an Object Explorer row. Editing
 * happens in the explorer's bottom bar, on the selected rows.
 */

'use client';

import { useAcousticAssignmentSummary } from '@/components/scene/useAcousticAssignmentSummary';
import type { MaterialOption } from '@/components/ui/MaterialSelect';

interface TreeItemMaterialLabelProps {
  geometryIds: string[];
  materials: MaterialOption[];
  materialColors: Map<string, string>;
  showScattering: boolean;
}

export function TreeItemMaterialLabel({ geometryIds, materials, materialColors, showScattering }: TreeItemMaterialLabelProps) {
  const { commonMaterialId, isMixed, unassignedCount, commonScattering } = useAcousticAssignmentSummary(geometryIds);

  if (geometryIds.length === 0) return null;

  const material = commonMaterialId ? materials.find((m) => m.id === commonMaterialId) : undefined;
  const text = isMixed ? 'Mixed' : material?.name ?? (commonMaterialId ? 'Material' : 'Unassigned');

  return (
    <span className="flex items-center gap-1 min-w-0 flex-1 text-[11px]" style={{ color: 'var(--color-secondary-hover)' }}>
      {/* The yellow pointer: something under this row still needs a material. */}
      {unassignedCount > 0 && (
        <span
          className="shrink-0 rounded-full"
          style={{ width: 6, height: 6, backgroundColor: 'var(--color-accent)' }}
          aria-label={`${unassignedCount} unassigned`}
        />
      )}
      {commonMaterialId && (
        <span
          className="shrink-0"
          style={{
            width: 8,
            height: 8,
            borderRadius: 'var(--radius-xs)',
            backgroundColor: materialColors.get(commonMaterialId) ?? 'var(--color-secondary-hover)',
          }}
          aria-hidden
        />
      )}
      <span className="truncate flex-1 min-w-0">{text}</span>
      {showScattering && (
        <span className="shrink-0 text-right font-mono tabular-nums" style={{ width: '4ch' }}>
          {commonScattering === null ? '–' : commonScattering.toFixed(2)}
        </span>
      )}
    </span>
  );
}
