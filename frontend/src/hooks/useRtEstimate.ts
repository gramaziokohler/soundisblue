'use client';

/** Hook estimating the room's reverberation time per octave band from the acoustic region box and the assigned materials. */

import { useMemo } from 'react';
import { useAcousticMaterialStore } from '@/store';
import { useAcousticRegionBounds } from '@/hooks/useAcousticRegionBounds';
import { estimateRtBands, type RtBand, type RtMaterial } from '@/lib/acoustics/rt-estimate';
import { RT_METER } from '@/utils/constants';

/**
 * Per-band Eyring reverberation time of the acoustic region before any run has measured it; null while
 * the region box or an assigned material is missing. Reads stores only (no API call), so the share view can use it.
 */
export function useRtEstimate(): RtBand[] | null {
  const { bounds } = useAcousticRegionBounds();
  const materialAssignments = useAcousticMaterialStore((s) => s.materialAssignments);
  const availableMaterials = useAcousticMaterialStore((s) => s.availableMaterials);
  const assigned = useMemo(() => {
    const byId = new Map(availableMaterials.map((m) => [m.id, m]));
    const materials: RtMaterial[] = [];
    for (const id of materialAssignments.values()) {
      const material = byId.get(id);
      if (material) materials.push(material);
    }
    return materials;
  }, [materialAssignments, availableMaterials]);
  // The region box is read from the viewer on every render (it fills in after load), so it is not memoised.
  return estimateRtBands(bounds, assigned, RT_METER.BANDS_HZ);
}
