import { describe, expect, it } from 'vitest';
import type { ReceiverData } from '@/types/receiver';
import { listenerForward, sceneViewpoint } from './listenerViews';

const expectVector = (actual: number[], expected: number[]) => {
  expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 9));
};

describe('listenerForward (first-person camera convention, Z-up)', () => {
  it('looks at -Y with yaw 0', () => {
    expectVector(listenerForward(0, 0), [0, -1, 0]);
  });

  it('turns toward -X with a positive yaw', () => {
    expectVector(listenerForward(Math.PI / 2, 0), [-1, 0, 0]);
  });

  it('looks up (+Z) with a positive pitch', () => {
    expectVector(listenerForward(0, Math.PI / 2), [0, 0, 1]);
    expect(listenerForward(0, 0.3)[2]).toBeGreaterThan(0);
  });

  it('is a unit vector', () => {
    const [x, y, z] = listenerForward(0.7, -0.4);
    expect(Math.hypot(x, y, z)).toBeCloseTo(1, 9);
  });
});

describe('sceneViewpoint', () => {
  it('gives the listener name, position, view direction and zoom', () => {
    const listener: ReceiverData = {
      id: 'r1', name: 'Desk', position: [1, 2, 1.6], yaw: Math.PI / 2, pitch: 0, orientationSaved: true, focalLength: 24,
    };
    const viewpoint = sceneViewpoint(listener);
    expect(viewpoint.listener_name).toBe('Desk');
    expect(viewpoint.position).toEqual([1, 2, 1.6]);
    expectVector(viewpoint.forward, [-1, 0, 0]);
    expect(viewpoint.focal_length_mm).toBe(24);
  });

  it('looks straight ahead without a saved orientation and has no zoom', () => {
    const viewpoint = sceneViewpoint({ id: 'r2', name: 'Door', position: [0, 0, 1.6] });
    expectVector(viewpoint.forward, [0, -1, 0]);
    expect(viewpoint.focal_length_mm).toBeNull();
  });

  it('uses the yaw and pitch even when the orientation was not saved explicitly', () => {
    const viewpoint = sceneViewpoint({ id: 'r3', name: 'Hall', position: [0, 0, 1.6], yaw: Math.PI / 2, orientationSaved: false });
    expectVector(viewpoint.forward, [-1, 0, 0]);
  });
});
