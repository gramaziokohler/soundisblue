import { describe, expect, it } from 'vitest';
import { bucketOf } from '@/lib/model/chunking';
import { bucketsToReload, diffManifests } from '@/lib/model/model-diff';
import { testManifest as manifest, testObject as object } from '@/lib/model/manifest-test-fixtures';
import type { ModelDiff } from '@/types';

const EMPTY: ModelDiff = { added: [], removed: [], changed: [], renamed: [], relayered: [] };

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
      added: ['e'], removed: ['d'], changed: ['a'], renamed: ['b'], relayered: ['c'],
    });
  });

  it('lists an object in each category that applies to it', () => {
    const after = manifest([object('a', { mesh: 'other', name: 'n', layer: 'l' })]);
    expect(diffManifests(manifest([object('a')]), after)).toEqual({
      ...EMPTY, changed: ['a'], renamed: ['a'], relayered: ['a'],
    });
  });
});

describe('bucketsToReload', () => {
  it('reloads the buckets of added, changed and removed ids', () => {
    const diff = { ...EMPTY, added: ['a'], changed: ['b'], removed: ['c'] };
    expect(bucketsToReload(diff, 16)).toEqual(new Set(['a', 'b', 'c'].map((id) => bucketOf(id, 16))));
  });

  it('reloads nothing when only names or layers changed', () => {
    expect(bucketsToReload({ ...EMPTY, renamed: ['a'], relayered: ['b'] }, 16).size).toBe(0);
  });
});
