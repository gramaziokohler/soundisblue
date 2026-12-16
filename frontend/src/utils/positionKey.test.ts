import { describe, expect, it } from 'vitest';
import {
  computePositionKey,
  computeSourceKey,
  directivityKeySuffix,
  groupSimulationSources,
  groupSoundsByPosition,
  isDirectionalSourceKey,
  isOmniDirectivity,
  parsePositionKey,
  positionKeyBase,
  resolveSimSourceKey,
  simulatedSoundPosition,
  soundsAtSimulatedPosition,
} from './positionKey';

const cardioid = { id: 'cardioid', yaw: 0.5, pitch: 0, roll: 0 };

describe('source keys with directivity', () => {
  it('omni sources keep the bare position key', () => {
    const pos: [number, number, number] = [1.2, 2.6, 0.4];
    expect(computeSourceKey(pos)).toBe(computePositionKey(pos));
    expect(computeSourceKey(pos, { id: 'omni', yaw: 1, pitch: 0, roll: 0 })).toBe(computePositionKey(pos));
    expect(isOmniDirectivity(undefined)).toBe(true);
    expect(isOmniDirectivity(cardioid)).toBe(false);
  });

  it('directional sources append a stable ~d suffix that parses back to the position', () => {
    const pos: [number, number, number] = [1.2, 2.6, 0.4];
    const key = computeSourceKey(pos, cardioid);
    expect(key).toMatch(/^pos_1\.00_3\.00_0\.00~d[0-9a-f]{8}$/);
    expect(isDirectionalSourceKey(key)).toBe(true);
    expect(positionKeyBase(key)).toBe(computePositionKey(pos));
    expect(parsePositionKey(key)).toEqual([1.0, 3.0, 0.0]);
    expect(parsePositionKey('r-uuid-1')).toBeNull();
    // same directivity, same suffix; different orientation / id, different suffix
    expect(directivityKeySuffix({ ...cardioid })).toBe(directivityKeySuffix(cardioid));
    expect(directivityKeySuffix({ ...cardioid, yaw: 0.6 })).not.toBe(directivityKeySuffix(cardioid));
    expect(directivityKeySuffix({ ...cardioid, id: 'figure_eight' })).not.toBe(directivityKeySuffix(cardioid));
    // sub-quantisation jitter does not change the key
    expect(directivityKeySuffix({ ...cardioid, yaw: 0.5 + 1e-7 })).toBe(directivityKeySuffix(cardioid));
  });

  it('groups co-located sounds by directivity', () => {
    const pos: [number, number, number] = [0, 0, 1.5];
    const { uniquePositions, soundToPosKey, sourceDirectivities } = groupSoundsByPosition([
      { id: 'a', position: pos },
      { id: 'b', position: pos, directivity: cardioid },
      { id: 'c', position: pos, directivity: { ...cardioid } },
      { id: 'd', position: pos, directivity: { id: 'omni', yaw: 0, pitch: 0, roll: 0 } },
    ]);
    expect(uniquePositions.size).toBe(2);
    expect(soundToPosKey.get('a')).toBe(soundToPosKey.get('d'));
    expect(soundToPosKey.get('b')).toBe(soundToPosKey.get('c'));
    expect(soundToPosKey.get('a')).not.toBe(soundToPosKey.get('b'));
    expect(sourceDirectivities.get(soundToPosKey.get('a')!)).toBeUndefined();
    expect(sourceDirectivities.get(soundToPosKey.get('b')!)).toEqual(cardioid);
  });
});

describe('1 m grouping', () => {
  it('puts sounds in one 1 m cell on one source key', () => {
    expect(computePositionKey([1.2, 2.1, 0.4])).toBe(computePositionKey([0.6, 1.6, -0.4]));
    expect(computePositionKey([1.2, 2.1, 0.4])).not.toBe(computePositionKey([1.6, 2.1, 0.4]));
  });
});

describe('resolveSimSourceKey', () => {
  const rows = (...keys: string[]) => (k: string) => keys.includes(k);

  it('returns the grid key when its simulated position is within 1 m', () => {
    const key = 'pos_1.00_2.00_0.00';
    expect(resolveSimSourceKey([1.4, 2.0, 0.0], rows(key), { [key]: [1.1, 2.0, 0.0] })).toBe(key);
  });

  it('skips a grid-key row whose simulated position is farther than 1 m (old finer-grid save)', () => {
    const gridKey = 'pos_1.00_2.00_0.00';
    const near = 'pos_2.00_2.00_0.00';
    // the row under the grid key was recorded at 0.5 m quantisation, 1.3 m from the sound
    const positions: Record<string, [number, number, number]> = { [gridKey]: [0.25, 2.0, 0.0], [near]: [1.9, 2.0, 0.0] };
    expect(resolveSimSourceKey([1.45, 2.0, 0.0], rows(gridKey, near), positions)).toBe(near);
    // with no other source in range the grid key is the last-resort key, never a different row
    expect(resolveSimSourceKey([1.45, 2.0, 0.0], rows(gridKey), { [gridKey]: [0.25, 2.0, 0.0] })).toBe(gridKey);
  });

  it('falls back to the key coordinate when no position is recorded', () => {
    const key = computePositionKey([1.2, 2.1, 0.4]);
    expect(resolveSimSourceKey([1.2, 2.1, 0.4], rows(key), {})).toBe(key);
  });

  it('plays the IR of the nearest simulated source up to 1 m away, not beyond', () => {
    const src = 'pos_5.00_5.00_0.00';
    const positions: Record<string, [number, number, number]> = { [src]: [5.4, 5.4, 0] };
    expect(resolveSimSourceKey([4.7, 4.9, 0.0], rows(src), positions)).toBe(src);
    expect(resolveSimSourceKey([4.0, 4.0, 0.0], rows(src), positions)).toBe(computePositionKey([4.0, 4.0, 0.0]));
  });

  it('prefers an omni row over a directional one, and an own directional row while the sound sits there', () => {
    const omni = 'pos_1.00_1.00_0.00';
    const dir = 'pos_1.00_1.00_0.00~dabcdef12';
    const positions: Record<string, [number, number, number]> = { [omni]: [1, 1, 0], [dir]: [1, 1, 0] };
    expect(resolveSimSourceKey([1.1, 1, 0], rows(omni, dir), positions)).toBe(omni);
    expect(resolveSimSourceKey([1.1, 1, 0], rows(omni, dir), positions, dir)).toBe(dir);
    expect(resolveSimSourceKey([3, 1, 0], rows(omni, dir), positions, dir)).not.toBe(dir);
    expect(resolveSimSourceKey([1.1, 1, 0], rows(dir), positions)).toBe(dir);
  });
});

describe('groupSimulationSources', () => {
  const cardioid = { id: 'cardioid', yaw: 0.5, pitch: 0, roll: 0 };
  const pos: [number, number, number] = [1, 2, 3];
  const variants = [
    { id: 'a', position: pos, prompt_index: 0, copy_index: 0, directivity: cardioid },
    { id: 'b', position: pos, prompt_index: 0, copy_index: 1, directivity: cardioid },
    { id: 'c', position: pos, prompt_index: 0, copy_index: 2, directivity: cardioid },
  ];

  it('simulates one directional source per card', () => {
    const { uniquePositions } = groupSimulationSources(variants, { 0: 1 });
    expect(uniquePositions.size).toBe(1);
    expect(isDirectionalSourceKey([...uniquePositions.keys()][0])).toBe(true);
  });

  it('maps every variant to the source key, not only the selected one', () => {
    const { soundToPosKey } = groupSimulationSources(variants, { 0: 1 });
    const key = computeSourceKey(pos, cardioid);
    expect(soundToPosKey.get('a')).toBe(key);
    expect(soundToPosKey.get('b')).toBe(key);
    expect(soundToPosKey.get('c')).toBe(key);
  });
});

describe('simulation offset of a linked sound', () => {
  const linked = { id: 's', position: [1, 2, 3] as [number, number, number], simulation_offset: [0, 0.4, -0.1] as [number, number, number] };

  it('simulates at position + offset, and at the position without one', () => {
    expect(simulatedSoundPosition(linked)).toEqual([1, 2.4, 2.9]);
    expect(simulatedSoundPosition({ position: [1, 2, 3] })).toEqual([1, 2, 3]);
  });

  it('soundsAtSimulatedPosition moves a copy, keeps untouched sounds as they are, and never applies the offset twice', () => {
    const plain = { id: 'p', position: [4, 5, 6] as [number, number, number] };
    const [moved, same] = soundsAtSimulatedPosition([linked, plain]);
    expect(moved).toEqual({ id: 's', position: [1, 2.4, 2.9] });
    expect('simulation_offset' in moved).toBe(false);
    expect(linked.position).toEqual([1, 2, 3]);
    expect(same).toBe(plain);
    expect(simulatedSoundPosition(moved)).toEqual([1, 2.4, 2.9]);
  });

  it('groups a sound at its simulated spot', () => {
    const { uniquePositions, soundToPosKey } = groupSoundsByPosition([linked]);
    expect(soundToPosKey.get('s')).toBe(computePositionKey([1, 2.4, 2.9]));
    expect([...uniquePositions.values()][0]).toEqual([1, 2.4, 2.9]);
    expect(groupSimulationSources([linked], {}).soundToPosKey.get('s')).toBe(computePositionKey([1, 2.4, 2.9]));
  });
});
