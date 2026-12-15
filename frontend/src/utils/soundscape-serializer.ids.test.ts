/**
 * A scene saved before S3.4 (one object id everywhere) still loads, and is written back in the new shape.
 *
 * The fixture is what the serializer wrote on feat/local-models before S3.4: links carry the object id in
 * `entity_node_ids` plus the deprecated `entity_node_id` / `entity_index`, and `entity_indices` holds
 * `parseInt(object id)` (here `3` for the GUID starting with "3c4d", nothing for the one starting with a letter).
 */
import { describe, expect, it } from 'vitest';
import { buildSoundscapeSavePayload, restoreSoundscapeState } from './soundscape-serializer';
import type { SoundscapeData } from '@/types/soundscape';
import type { SimulationAcousticSelection } from '@/types/acoustics';
import type { SavedObjectVisibility } from '@/types/card';
import beforeOneId from './fixtures/soundscape-before-one-id.json';

const WALL = 'a1b2c3d4-0000-4000-8000-000000000001';
const GLASS = '3c4d5e6f-0000-4000-8000-000000000002';

/** The model fields every engine card carries after a restore (the serializer writes them untyped). */
interface ModelFields {
  speckleMaterialAssignments?: Record<string, string>;
  speckleScatteringAssignments?: Record<string, number>;
  speckleGeometryObjectIds?: string[];
  speckleAcousticSelection?: SimulationAcousticSelection;
  savedObjectVisibility?: SavedObjectVisibility;
}

const oldScene = (): SoundscapeData => structuredClone(beforeOneId) as unknown as SoundscapeData;

function restoreAndSave(scene: SoundscapeData) {
  const restored = restoreSoundscapeState(scene, '/audio');
  const written = buildSoundscapeSavePayload(
    'p-old', 'Hall', restored.soundConfigs, restored.soundEvents,
    { duration: 5, steps: 50, negativePrompt: '', audioModel: 'tangoflux', orchestrateSoundsEnabled: false },
    {}, {}, [], [], null, restored.simulationConfigs, null,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    restored.acousticRegion,
  ).soundscape_data;
  return { restored, written };
}

describe('a scene saved before one object id', () => {
  it('restores every sound link with the object id as its only id', () => {
    const { restored } = restoreAndSave(oldScene());
    const entities = restored.soundConfigs[0].entities ?? [];
    expect(entities.map((e) => e.id)).toEqual([WALL, GLASS]);
    expect(entities.map((e) => e.index)).toEqual([0, 1]);
    expect(entities.map((e) => e.name)).toEqual(['Wall A', 'Glass B']);
    for (const entity of entities) expect(entity).not.toHaveProperty('applicationId');
    expect(restored.soundEvents[0].entity_index).toBe(0);
  });

  it('restores material and scattering assignments, the hidden objects and the simulation region', () => {
    const { restored } = restoreAndSave(oldScene());
    const sim = restored.simulationConfigs[0] as ModelFields;
    expect(sim.speckleMaterialAssignments).toEqual({ [WALL]: 'concrete', [GLASS]: 'glass' });
    expect(sim.speckleScatteringAssignments).toEqual({ [WALL]: 0.3 });
    expect(sim.speckleGeometryObjectIds).toEqual([WALL, GLASS]);
    expect(sim.speckleAcousticSelection?.geometryIds).toEqual([WALL, GLASS]);
    expect(sim.savedObjectVisibility?.hiddenIds).toEqual([GLASS]);
    expect(restored.acousticRegion?.geometryIds).toEqual([WALL, GLASS]);
  });

  it('is written back in the new shape: object ids and aligned entity indices, no deprecated link fields', () => {
    const { written } = restoreAndSave(oldScene());
    const card = written.sound_configs[0];
    expect(card.entity_node_ids).toEqual([WALL, GLASS]);
    expect(card.entity_indices).toEqual([0, 1]);
    expect(card.entity_meta).toEqual([{ name: 'Wall A', layer: 'Acoustics::Walls' }, { name: 'Glass B', layer: 'Acoustics::Glass' }]);
    expect(card).not.toHaveProperty('entity_node_id');
    expect(card).not.toHaveProperty('entity_index');

    const sim = written.simulation_configs?.[0];
    expect(sim?.speckle_material_assignments).toEqual({ [WALL]: 'concrete', [GLASS]: 'glass' });
    expect(sim?.speckle_scattering_assignments).toEqual({ [WALL]: 0.3 });
    expect(sim?.speckle_geometry_object_ids).toEqual([WALL, GLASS]);
    expect(sim?.speckle_acoustic_selection?.geometry_ids).toEqual([WALL, GLASS]);
    expect(sim?.saved_object_visibility?.hidden_ids).toEqual([GLASS]);
    expect(written.acoustic_region?.geometry_ids).toEqual([WALL, GLASS]);
    expect(written.sound_events[0].entity_index).toBe(0);
  });

  it('reads indices that the old writer derived from digit-leading ids as positions', () => {
    const scene = oldScene();
    const ids = [GLASS, '7e8f9a0b-0000-4000-8000-000000000003'];
    Object.assign(scene.sound_configs[0], { entity_node_ids: ids, entity_indices: [3, 7] });
    const { restored, written } = restoreAndSave(scene);
    expect(restored.soundConfigs[0].entities?.map((e) => e.index)).toEqual([0, 1]);
    expect(written.sound_configs[0].entity_indices).toEqual([0, 1]);
  });

  it('keeps names and layers with their object when an entity has no object id', () => {
    const { restored } = restoreAndSave(oldScene());
    const config = { ...restored.soundConfigs[0] };
    config.entities = [{ name: 'Foley spot' }, ...(config.entities ?? [])];
    const written = buildSoundscapeSavePayload(
      'p-old', 'Hall', [config], [],
      { duration: 5, steps: 50, negativePrompt: '', audioModel: 'tangoflux', orchestrateSoundsEnabled: false },
    ).soundscape_data;
    expect(written.sound_configs[0].entity_node_ids).toEqual([WALL, GLASS]);
    expect(written.sound_configs[0].entity_meta?.map((m) => m.name)).toEqual(['Wall A', 'Glass B']);
  });

  it('is stable: a second load and save writes the same scene', () => {
    const first = restoreAndSave(oldScene()).written;
    const second = restoreAndSave(first as SoundscapeData).written;
    expect(second.sound_configs).toEqual(first.sound_configs);
    expect(second.simulation_configs).toEqual(first.simulation_configs);
  });
});
