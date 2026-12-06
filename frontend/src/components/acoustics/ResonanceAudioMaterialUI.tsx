/**
 * ResonanceAudioMaterialUI Component
 *
 * Material assignment UI for Resonance Audio (ShoeBox acoustics): one row with the all-faces picker,
 * opening onto the six faces as opposite pairs (Floor / Ceiling, Left / Right, Front / Back).
 */

'use client';

import { useMemo, useState } from 'react';
import { MaterialSelect, type MaterialOption } from '@/components/ui/MaterialSelect';
import { ShoeboxDisclosure } from '@/components/acoustics/ShoeboxDisclosure';
import { RESONANCE_AUDIO } from '@/utils/constants';
import { getMaterialColorByAbsorption } from '@/utils/utils';
import type { ResonanceRoomMaterial } from '@/types/audio';

interface ResonanceAudioMaterialUIProps {
  materials: ResonanceRoomMaterial;
  onUpdateMaterials: (materials: ResonanceRoomMaterial) => void;
  /** Read-only: the pickers show the assignment but never open (share view). */
  disabled?: boolean;
}

type RoomFace = 'left' | 'right' | 'front' | 'back' | 'down' | 'up';

const FACE_LABELS: Record<RoomFace, string> = {
  left: 'Left',
  right: 'Right',
  front: 'Front',
  back: 'Back',
  down: 'Floor',
  up: 'Ceiling',
};

const FACE_ORDER: RoomFace[] = ['left', 'right', 'front', 'back', 'down', 'up'];

/** Grid order: opposite faces side by side, one pair per row (floor first, the face most often treated). */
const FACE_GRID_ORDER: RoomFace[] = ['down', 'up', 'left', 'right', 'front', 'back'];

/** Faces per grid row: the right column opens its picker to the left. */
const FACES_PER_ROW = 2;

const MATERIAL_LABELS: Record<string, string> = {
  transparent: 'Open (No Reflection)',
  'acoustic-ceiling-tiles': 'Acoustic Tiles',
  'brick-bare': 'Brick (Bare)',
  'brick-painted': 'Brick (Painted)',
  'concrete-block-coarse': 'Concrete (Coarse)',
  'concrete-block-painted': 'Concrete (Painted)',
  'curtain-heavy': 'Curtain (Heavy)',
  'fiber-glass-insulation': 'Fiberglass Insulation',
  'glass-thin': 'Glass (Thin)',
  'glass-thick': 'Glass (Thick)',
  grass: 'Grass',
  'linoleum-on-concrete': 'Linoleum on Concrete',
  marble: 'Marble',
  metal: 'Metal',
  'parquet-on-concrete': 'Parquet on Concrete',
  'plaster-rough': 'Plaster (Rough)',
  'plaster-smooth': 'Plaster (Smooth)',
  'plywood-panel': 'Plywood Panel',
  'polished-concrete-or-tile': 'Polished Concrete/Tile',
  'sheet-rock': 'Sheet Rock',
  'water-or-ice-surface': 'Water/Ice Surface',
  'wood-ceiling': 'Wood Ceiling',
  'wood-panel': 'Wood Panel',
  uniform: 'Uniform (0.5)',
};

function buildResonanceMaterialOptions(): MaterialOption[] {
  return Object.entries(RESONANCE_AUDIO.MATERIAL_ABSORPTION)
    .map(([id, absorption]) => ({
      id,
      name: MATERIAL_LABELS[id] ?? id,
      absorption,
    }))
    .sort((a, b) => a.absorption - b.absorption);
}

export function ResonanceAudioMaterialUI({
  materials,
  onUpdateMaterials,
  disabled = false,
}: ResonanceAudioMaterialUIProps) {
  const sortedMaterials = useMemo(() => buildResonanceMaterialOptions(), []);

  const materialColors = useMemo(() => {
    const colors = new Map<string, string>();
    sortedMaterials.forEach((m) => {
      colors.set(m.id, getMaterialColorByAbsorption(m.absorption));
    });
    return colors;
  }, [sortedMaterials]);

  const distinctCount = useMemo(
    () => new Set(FACE_ORDER.map((face) => materials[face])).size,
    [materials],
  );
  const allFacesMaterial = distinctCount === 1 ? materials.left : null;
  const isAllFacesMixed = allFacesMaterial === null;

  // The common case (one material everywhere) stays closed; a room already set per face opens on its faces.
  const [facesOpen, setFacesOpen] = useState(isAllFacesMixed);

  const handleAllFacesChange = (value: string) => {
    if (!value) return;
    onUpdateMaterials({
      left: value,
      right: value,
      front: value,
      back: value,
      down: value,
      up: value,
    });
  };

  const handleFaceChange = (face: RoomFace, value: string) => {
    if (!value) return;
    onUpdateMaterials({
      ...materials,
      [face]: value,
    });
  };

  return (
    <ShoeboxDisclosure
      label="Materials"
      summary={isAllFacesMixed ? `${distinctCount} materials` : 'all faces'}
      open={facesOpen}
      onOpenChange={setFacesOpen}
      bodyClassName="shoebox-faces"
      actions={
        <MaterialSelect
          value={allFacesMaterial ?? ''}
          onChange={handleAllFacesChange}
          materials={sortedMaterials}
          materialColors={materialColors}
          placeholder={isAllFacesMixed ? '(mixed)' : undefined}
          isMixed={isAllFacesMixed}
          variant="resonance"
          allowClear={false}
          disabled={disabled}
        />
      }
    >
      {FACE_GRID_ORDER.map((face, i) => (
        <div key={face} className="card-field min-w-0" role="group" aria-label={FACE_LABELS[face]}>
          <span aria-hidden className="text-xxs text-secondary-hover whitespace-nowrap">{FACE_LABELS[face]}</span>
          <MaterialSelect
            value={materials[face]}
            onChange={(v) => handleFaceChange(face, v)}
            materials={sortedMaterials}
            materialColors={materialColors}
            variant="resonance"
            allowClear={false}
            fitContent={false}
            alignRight={i % FACES_PER_ROW === FACES_PER_ROW - 1}
            disabled={disabled}
          />
        </div>
      ))}
    </ShoeboxDisclosure>
  );
}
