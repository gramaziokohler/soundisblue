import { describe, expect, it } from 'vitest';
import { bucketOf } from '@/lib/model/chunking';
import { bucketsToReload, diffManifests } from '@/lib/model/model-diff';
import {
  testManifest as manifest,
  testMaterial as material,
  testObject as object,
} from '@/lib/model/manifest-test-fixtures';
import type { ModelDiff } from '@/types';

const EMPTY: ModelDiff = { added: [], removed: [], changed: [], renamed: [], relayered: [], restyled: [] };

describe('diffManifests', () => {
  const before = manifest([object('a'), object('b'), object('c'), object('d')]);

  it('finds nothing between equal revisions, whatever their order', () => {
    expect(diffManifests(before, manifest([...before.objects].reverse()))).toEqual(EMPTY);
  });

  it('sorts every difference into its category', () => {
    const after = manifest([
      object('a', { mesh: 'other' }),
      object('b', { name: 'renamed' }),
      object('c', { layer: 'floor' }),
      object('e'),
    ]);
    expect(diffManifests(before, after)).toEqual({
      added: ['e'], removed: ['d'], changed: ['a'], renamed: ['b'], relayered: ['c'], restyled: [],
    });
  });

  it('lists an object in each category that applies to it', () => {
    const after = manifest([object('a', { mesh: 'other', name: 'n', layer: 'l' })]);
    expect(diffManifests(manifest([object('a')]), after)).toEqual({
      ...EMPTY, changed: ['a'], renamed: ['a'], relayered: ['a'],
    });
  });
});

describe('diffManifests: restyled', () => {
  const red = material('red', { color: '#ff0000' });
  const before = manifest([object('a', { material: 'red' }), object('b'), object('c', { material: 'red' })], [], [red]);

  it('lists an object whose material values changed, in the order of the new revision', () => {
    const after = manifest(
      [object('c', { material: 'red' }), object('b'), object('a', { material: 'red' })],
      [],
      [{ ...red, opacity: 0.4 }],
    );
    expect(diffManifests(before, after)).toEqual({ ...EMPTY, restyled: ['c', 'a'] });
  });

  it.each([
    ['color', { color: '#00ff00' }],
    ['opacity', { opacity: 0.5 }],
    ['roughness', { roughness: 0.1 }],
    ['metalness', { metalness: 1 }],
    ['emissive', { emissive: '#111111' }],
  ])('counts a change of %s', (_field, change) => {
    const after = manifest(before.objects, [], [{ ...red, ...change }]);
    expect(diffManifests(before, after).restyled).toEqual(['a', 'c']);
  });

  it('lists an object whose material was set or unset', () => {
    const after = manifest([object('a'), object('b', { material: 'red' }), object('c', { material: 'red' })], [], [red]);
    expect(diffManifests(before, after)).toEqual({ ...EMPTY, restyled: ['a', 'b'] });
  });

  it('takes a reference missing from the table as no material', () => {
    const missing = manifest([object('a', { material: 'gone' }), object('b'), object('c', { material: 'red' })], [], [red]);
    expect(diffManifests(before, missing).restyled).toEqual(['a']);
    expect(diffManifests(manifest([object('b')]), manifest([object('b', { material: 'gone' })])).restyled).toEqual([]);
  });

  it('ignores a renamed material and a new material id with the same values', () => {
    const renamed = manifest(before.objects, [], [{ ...red, name: 'Rouge' }]);
    expect(diffManifests(before, renamed)).toEqual(EMPTY);
    const copy = { ...red, id: 'red-2', name: 'Red copy' };
    const reassigned = manifest(
      [object('a', { material: 'red-2' }), object('b'), object('c', { material: 'red' })],
      [],
      [red, copy],
    );
    expect(diffManifests(before, reassigned)).toEqual(EMPTY);
  });

  it('does not list added or removed objects', () => {
    const after = manifest([object('a', { material: 'red' }), object('d', { material: 'red' })], [], [{ ...red, opacity: 0.2 }]);
    expect(diffManifests(before, after)).toEqual({ ...EMPTY, added: ['d'], removed: ['b', 'c'], restyled: ['a'] });
  });
});

describe('bucketsToReload', () => {
  it('reloads the buckets of added, changed, removed and restyled ids', () => {
    const diff = { ...EMPTY, added: ['a'], changed: ['b'], removed: ['c'], restyled: ['d'] };
    expect(bucketsToReload(diff, 16)).toEqual(new Set(['a', 'b', 'c', 'd'].map((id) => bucketOf(id, 16))));
  });

  it('reloads nothing when only names or layers changed', () => {
    expect(bucketsToReload({ ...EMPTY, renamed: ['a'], relayered: ['b'] }, 16).size).toBe(0);
  });
});
