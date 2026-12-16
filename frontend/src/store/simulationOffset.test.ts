import { beforeEach, describe, expect, it, vi } from 'vitest';

// The viewer cannot load in Node; the stores only reference its extension classes.
vi.mock('@speckle/viewer', () => ({
  FilteringExtension: class {},
  CameraController: class {},
  SelectionExtension: class {},
  Viewer: class {},
}));
import { useSoundscapeStore } from '@/store';
import { foldSimulationOffsetIntoPosition } from '@/utils/foldSimulationOffset';
import type { SoundEvent, SoundGenerationConfig } from '@/types';

const event = (id: string, promptIndex: number, over: Partial<SoundEvent> = {}): SoundEvent => ({
  id, url: `/${id}.wav`, position: [1, 2, 3], geometry: { vertices: [], faces: [] },
  prompt_index: promptIndex, config_id: `c${promptIndex}`, entity_index: 4, ...over,
});
const OFFSET: [number, number, number] = [0, 0.05, 0];

const eventOf = (id: string) => useSoundscapeStore.getState().generatedSounds.find((s) => s.id === id);
const dataEventOf = (id: string) => useSoundscapeStore.getState().soundscapeData?.find((s) => s.id === id);

beforeEach(() => {
  const events = [
    event('a0', 0), event('a1', 0), // two variants of card 0
    event('a-other', 0, { entity_index: 9, position: [7, 7, 7] }), // card 0, another object
    event('b0', 1),
  ];
  useSoundscapeStore.setState({
    soundConfigs: [{ config_id: 'c0' }, { config_id: 'c1' }] as unknown as SoundGenerationConfig[],
    soundscapeData: events,
    generatedSounds: events,
  });
});

describe('updateSoundSimulationOffset', () => {
  it('sets the offset on every variant of the card on that object, in both event lists', () => {
    useSoundscapeStore.getState().updateSoundSimulationOffset('a0', OFFSET);
    for (const get of [eventOf, dataEventOf]) {
      expect(get('a0')?.simulation_offset).toEqual(OFFSET);
      expect(get('a1')?.simulation_offset).toEqual(OFFSET);
      expect(get('a-other')?.simulation_offset).toBeUndefined();
      expect(get('b0')?.simulation_offset).toBeUndefined();
    }
  });

  it('clears the field with null or a zero vector', () => {
    const { updateSoundSimulationOffset } = useSoundscapeStore.getState();
    updateSoundSimulationOffset('a0', OFFSET);
    updateSoundSimulationOffset('a0', null);
    expect(eventOf('a1') && 'simulation_offset' in eventOf('a1')!).toBe(false);
    updateSoundSimulationOffset('a0', OFFSET);
    updateSoundSimulationOffset('a0', [0, 0, 0]);
    expect(eventOf('a0') && 'simulation_offset' in eventOf('a0')!).toBe(false);
  });

  it('is dropped when the sound moves, is detached, or is linked again', () => {
    const store = () => useSoundscapeStore.getState();
    store().updateSoundSimulationOffset('a0', OFFSET);
    store().updateSoundPosition('a0', [5, 5, 5]);
    expect(eventOf('a0')?.simulation_offset).toBeUndefined();

    store().updateSoundSimulationOffset('a0', OFFSET);
    store().handleDetachSoundFromEntity(0);
    expect(eventOf('a1')?.simulation_offset).toBeUndefined();

    store().updateSoundSimulationOffset('a0', OFFSET);
    store().selectLinkedEntity('a0', 2, [9, 9, 9]);
    expect(eventOf('a1')?.simulation_offset).toBeUndefined();
  });
});

describe('foldSimulationOffsetIntoPosition (user Unlink)', () => {
  it('moves the sphere to the simulated spot, so unlinking does not change the simulation', () => {
    const store = () => useSoundscapeStore.getState();
    store().updateSoundSimulationOffset('a0', OFFSET);
    foldSimulationOffsetIntoPosition(0);
    store().handleDetachSoundFromEntity(0);
    for (const get of [eventOf, dataEventOf]) {
      expect(get('a0')?.position).toEqual([1, 2.05, 3]);
      expect(get('a1')?.position).toEqual([1, 2.05, 3]);
      expect(get('a0')?.simulation_offset).toBeUndefined();
      expect(get('a0')?.entity_index).toBeUndefined();
      expect(get('a-other')?.position).toEqual([7, 7, 7]); // no offset: left alone
    }
  });
});
