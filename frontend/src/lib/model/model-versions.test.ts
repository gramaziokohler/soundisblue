import { describe, expect, it } from 'vitest';
import type { ProjectRevisionInfo } from '@/types';
import { removalNote } from './model-versions';

/** Versions `from` to 1, newest first; those in `deleted` have only their manifest left. */
const versions = (from: number, deleted: number[] = []): ProjectRevisionInfo[] =>
  Array.from({ length: from }, (_, i) => from - i).map((version) => ({
    project_id: 'p1', revision: version + 20, parent_revision: null, version, session_id: null,
    geometry_deleted: deleted.includes(version), source_kind: 'upload', file_name: 'hall.3dm', n_objects: 1,
    n_triangles: 1, created_at: '',
  }));

describe('the version a new one removes', () => {
  it('is none while fewer than ten exist', () => {
    expect(removalNote([])).toBeNull();
    expect(removalNote(versions(9))).toBeNull();
  });
  it('is the oldest once ten exist', () => {
    expect(removalNote(versions(10))).toContain('v1 will be removed');
  });
  it('does not count versions that already lost their geometry', () => {
    expect(removalNote(versions(10, [1]))).toBeNull();
    expect(removalNote(versions(12, [1, 2]))).toContain('v3 will be removed');
    expect(removalNote(versions(11, [4]))).toContain('v1 will be removed');
  });
});
