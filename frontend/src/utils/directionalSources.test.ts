import { describe, expect, it } from 'vitest';
import { countDirectionalSimulationSources } from './directionalSources';

const cardioid = { id: 'cardioid', yaw: 0, pitch: 0, roll: 0 };
const omni = { id: 'omni', yaw: 0, pitch: 0, roll: 0 };

const sound = (id: string, prompt: number, x: number, directivity?: typeof cardioid, copy = 0) => ({
  id, prompt_index: prompt, copy_index: copy, position: [x, 0, 1] as [number, number, number], directivity,
});

// card 0 and 1 belong to scene 0, card 2 to scene 1
const cards = [{ parentUsageOriginalIndex: 0 }, { parentUsageOriginalIndex: 0 }, { parentUsageOriginalIndex: 1 }];

const count = (over: Partial<Parameters<typeof countDirectionalSimulationSources>[0]> = {}) =>
  countDirectionalSimulationSources({
    sounds: [sound('a', 0, 0, cardioid), sound('b', 1, 2, omni), sound('c', 2, 4, cardioid)],
    cards,
    activeSoundParentIndex: null,
    mutedSounds: new Set(),
    soloedSounds: new Set(),
    muteSoloGroups: null,
    selectedVariants: {},
    ...over,
  });

describe('countDirectionalSimulationSources', () => {
  it('counts the directional sources a run sends, not the omni ones', () => {
    expect(count()).toBe(2);
  });

  it('only counts the active sound scene', () => {
    expect(count({ activeSoundParentIndex: 0 })).toBe(1);
    expect(count({ activeSoundParentIndex: 0, sounds: [sound('b', 1, 2, omni), sound('c', 2, 4, cardioid)] })).toBe(0);
  });

  it('leaves out muted tracks and tracks a solo silences', () => {
    expect(count({ mutedSounds: new Set(['a']) })).toBe(1);
    expect(count({ soloedSounds: new Set(['b']) })).toBe(0);
  });

  it('counts the selected variant of a prompt only', () => {
    const sounds = [sound('v0', 0, 0, cardioid, 0), sound('v1', 0, 0, undefined, 1)];
    expect(count({ sounds, selectedVariants: { 0: 1 } })).toBe(0);
    expect(count({ sounds, selectedVariants: { 0: 0 } })).toBe(1);
  });
});
