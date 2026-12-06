/** Summary of the acoustic material and scattering assigned to a set of geometry ids (one row, or a selection). */

import { useMemo } from 'react';
import { useAcousticMaterialStore } from '@/store';
import { PYROOMACOUSTICS_DEFAULT_SCATTERING } from '@/utils/constants';

interface AcousticAssignmentSummary {
  /** The one material every assigned id shares, or null (none assigned, or several materials). */
  commonMaterialId: string | null;
  /** True when the ids carry more than one material. */
  isMixed: boolean;
  /** Ids with no material yet. */
  unassignedCount: number;
  /** The one scattering value every id shares, or null when they differ (or there are no ids). */
  commonScattering: number | null;
}

/**
 * Reads the material store for `geometryIds` and reduces it to what a row label
 * or the selection editor shows: common material, mixed flag, unassigned count
 * and common scattering.
 */
export function useAcousticAssignmentSummary(geometryIds: string[]): AcousticAssignmentSummary {
  const materialAssignments = useAcousticMaterialStore((s) => s.materialAssignments);
  const scatteringAssignments = useAcousticMaterialStore((s) => s.scatteringAssignments);

  return useMemo(() => {
    const materials = new Set<string>();
    const scatterings = new Set<number>();
    let unassignedCount = 0;
    for (const id of geometryIds) {
      const materialId = materialAssignments.get(id);
      if (materialId) materials.add(materialId);
      else unassignedCount += 1;
      scatterings.add(scatteringAssignments.get(id) ?? PYROOMACOUSTICS_DEFAULT_SCATTERING);
    }
    return {
      commonMaterialId: materials.size === 1 ? Array.from(materials)[0] : null,
      isMixed: materials.size > 1,
      unassignedCount,
      commonScattering: scatterings.size === 1 ? Array.from(scatterings)[0] : null,
    };
  }, [geometryIds, materialAssignments, scatteringAssignments]);
}
