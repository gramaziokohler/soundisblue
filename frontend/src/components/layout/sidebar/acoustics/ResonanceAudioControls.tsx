'use client';

/** Controls of a Resonance Audio simulation card for its rooms, materials and positions. */

import React, { useMemo, useState } from 'react';
import { Eye, EyeOff, RefreshCw } from 'lucide-react';
import { ResonanceAudioMaterialUI } from '@/components/acoustics/ResonanceAudioMaterialUI';
import { ShoeboxDisclosure } from '@/components/acoustics/ShoeboxDisclosure';
import { IconButton } from '@/components/ui/IconButton';
import { PositionWidget } from '@/components/ui/PositionWidget';
import { Notice } from '@/components/ui/Notice';
import { useCanEdit } from '@/hooks/useCanEdit';
import { useAcousticsSimulationStore, useUIStore } from '@/store';
import { aabbsOverlap } from '@/lib/audio/utils/resonance-rooms';
import { getSandboxResonanceBoundsFromScene } from '@/lib/three/placeholder-room-manager';
import { RESONANCE_AUDIO } from '@/utils/constants';
import type { ResonanceSimulationConfig, ResonanceRoom } from '@/types/acoustics';
import type { ResonanceRoomMaterial } from '@/types/audio';

interface ResonanceAudioControlsProps {
  config: ResonanceSimulationConfig;
  className?: string;
}

/** Decimals of the closed room summary ("6.0 × 4.0 × 2.8 m"); the fields keep their own 2. */
const SIZE_SUMMARY_PRECISION = 1;

const AXES_WDH = ['W', 'D', 'H'] as const;

function centerOf(room: ResonanceRoom): [number, number, number] {
  const b = room.bounds;
  if (!b) return [0, 0, 0];
  return [
    (b.min[0] + b.max[0]) / 2,
    (b.min[1] + b.max[1]) / 2,
    (b.min[2] + b.max[2]) / 2,
  ];
}

function sizeOf(room: ResonanceRoom): [number, number, number] {
  const b = room.bounds;
  if (!b) return [RESONANCE_AUDIO.DEFAULT_ROOM_DIMENSIONS.width, RESONANCE_AUDIO.DEFAULT_ROOM_DIMENSIONS.depth, RESONANCE_AUDIO.DEFAULT_ROOM_DIMENSIONS.height];
  return [
    b.max[0] - b.min[0],
    b.max[1] - b.min[1],
    b.max[2] - b.min[2],
  ];
}

/**
 * ShoeBox Acoustics Controls
 *
 * Per-card room: position, size, materials, and bounding-box visibility. Two lines by default:
 * "Room" (size summary, show-box and fit-to-model buttons; opens Position and Size) and "Materials"
 * (all-faces picker; opens the six faces). The box is usually moved with the gumball in the viewer.
 */
export function ResonanceAudioControls({
  config,
  className = '',
}: ResonanceAudioControlsProps) {
  const canEdit = useCanEdit();
  // Same rule as the Card's blue shell (hasResult = completed).
  const onBlue = config.state === 'completed';
  const [roomOpen, setRoomOpen] = useState(false);
  const hiddenResonanceBoxIds = useAcousticsSimulationStore((s) => s.hiddenResonanceBoxIds);
  const activeResonanceIds = useAcousticsSimulationStore((s) => s.activeResonanceIds);
  const simulationConfigs = useAcousticsSimulationStore((s) => s.simulationConfigs);
  const showBox = !hiddenResonanceBoxIds.includes(config.id);

  const materials = config.room.materials;
  const position = centerOf(config.room);
  const size = sizeOf(config.room);

  const overlappingNames = useMemo(() => {
    const bounds = config.room.bounds;
    if (!bounds) return [];
    return simulationConfigs
      .filter((c) =>
        c.type === 'resonance'
        && c.id !== config.id
        && activeResonanceIds.includes(c.id)
        && c.room.bounds
        && aabbsOverlap(bounds, c.room.bounds),
      )
      .map((c) => c.display_name || 'ShoeBox');
  }, [config.id, config.room.bounds, simulationConfigs, activeResonanceIds]);

  const applyCenter = (center: [number, number, number]) => {
    const [w, d, h] = size;
    const half: [number, number, number] = [w / 2, d / 2, h / 2];
    useAcousticsSimulationStore.getState().setResonanceRoomBounds(config.id, {
      min: [center[0] - half[0], center[1] - half[1], center[2] - half[2]],
      max: [center[0] + half[0], center[1] + half[1], center[2] + half[2]],
    });
  };

  const applySize = (next: [number, number, number]) => {
    const minExtent = RESONANCE_AUDIO.MIN_ROOM_EXTENT;
    const [cx, cy, cz] = position;
    const w = Math.max(next[0], minExtent);
    const d = Math.max(next[1], minExtent);
    const h = Math.max(next[2], minExtent);
    useAcousticsSimulationStore.getState().setResonanceRoomBounds(config.id, {
      min: [cx - w / 2, cy - d / 2, cz - h / 2],
      max: [cx + w / 2, cy + d / 2, cz + h / 2],
    });
  };

  const handleMaterials = (next: ResonanceRoomMaterial) => {
    useAcousticsSimulationStore.getState().setResonanceRoomMaterials(config.id, next);
  };

  const handleReset = () => {
    const { globalSpeckleData, speckleBounds } = useUIStore.getState();
    // Home stage (no model): refit to the pending/generated sounds.
    const bounds = globalSpeckleData ? speckleBounds : getSandboxResonanceBoundsFromScene();
    if (!bounds) return;
    useAcousticsSimulationStore.getState().resetResonanceRoom(config.id, bounds);
  };

  const sizeSummary = `${size.map((v) => v.toFixed(SIZE_SUMMARY_PRECISION)).join(' × ')} m`;

  return (
    <div className={`card-stack min-w-0 ${className}`}>
      <ShoeboxDisclosure
        label="Room"
        summary={sizeSummary}
        open={roomOpen}
        onOpenChange={setRoomOpen}
        bodyClassName="shoebox-geometry"
        actions={
          <>
            <IconButton
              icon={showBox ? <Eye /> : <EyeOff />}
              label={showBox ? 'Hide bounding box' : 'Show bounding box'}
              onClick={() => useAcousticsSimulationStore.getState().toggleResonanceBoxHidden(config.id)}
              disabled={!canEdit}
              onBlue={onBlue}
              active={showBox}
            />
            <IconButton
              icon={<RefreshCw />}
              label="Reset bounding box to model bounds"
              onClick={handleReset}
              disabled={!canEdit}
              onBlue={onBlue}
            />
          </>
        }
      >
        <PositionWidget
          layout="inline"
          label="Position"
          position={position}
          onUpdatePosition={applyCenter}
          disabled={!canEdit}
          onBlueBackground={onBlue}
        />
        <PositionWidget
          layout="inline"
          label="Size"
          axisLabels={AXES_WDH}
          position={size}
          onUpdatePosition={applySize}
          disabled={!canEdit}
          onBlueBackground={onBlue}
        />
      </ShoeboxDisclosure>

      {overlappingNames.length > 0 && (
        <Notice
          type="info"
          variant="tag"
          message={`Overlaps ${overlappingNames.join(', ')}`}
        />
      )}

      <ResonanceAudioMaterialUI
        materials={materials}
        onUpdateMaterials={canEdit ? handleMaterials : () => {}}
        disabled={!canEdit}
      />
    </div>
  );
}
