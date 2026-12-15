import { describe, expect, it } from 'vitest';
import { toAssignmentMap } from './assignment-map';

describe('toAssignmentMap', () => {
  it('keeps every saved key as it is: the object id is the key the store and the viewer use', () => {
    const map = toAssignmentMap({ 'a1b2c3d4-0000-4000-8000-000000000001': 'concrete', '3c4d#2': 'glass' });
    expect(Array.from(map)).toEqual([['a1b2c3d4-0000-4000-8000-000000000001', 'concrete'], ['3c4d#2', 'glass']]);
  });

  it('is empty without assignments', () => {
    expect(toAssignmentMap(undefined).size).toBe(0);
    expect(toAssignmentMap(null).size).toBe(0);
  });
});
