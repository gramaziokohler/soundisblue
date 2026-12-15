import { describe, expect, it } from 'vitest';
import type { ModelUpload } from '@/store/modelUploadSlice';
import type { StorageProjectUsage, StorageUsageResponse, StorageVersionUsage } from '@/types';
import { MODEL_VERSION } from '@/utils/constants';
import {
  bytesStillNeeded, describeSelection, EMPTY_SELECTION, isVersionSelected, projectBlock, pruneSelection, sortedProjects,
  toggleProject, toggleVersion, usageLevel, versionBlock, type StorageSelection,
} from './storage-selection';

const version = (n: number, change: Partial<StorageVersionUsage> = {}): StorageVersionUsage => ({
  version: n, revision: n, created_at: '', file_name: 'hall.3dm', bytes: 10, freeable_bytes: 1, in_use: false, n_simulations: 0,
  ...change,
});
const project = (id: string, model_bytes: number, versions: StorageVersionUsage[]): StorageProjectUsage => ({
  project_id: id, name: id.toUpperCase(), model_bytes, source_bytes: 0, versions,
});
const usage = (projects: StorageProjectUsage[], used_bytes = 100, limit_bytes = 100): StorageUsageResponse => ({
  used_bytes, limit_bytes, projects,
});
const upload = (change: Partial<ModelUpload> = {}): ModelUpload => ({
  phase: 'needs_space', kind: 'model', fileName: 'hall.3dm', isReimport: false, createsProject: false, projectId: 'a', uploadId: 'u1', sentBytes: 0,
  totalBytes: 0, jobId: null, job: null, result: null, error: null, errorStatus: null,
  needsSpace: { status: 'needs_space', project_id: 'a', upload_id: 'u1', needed_bytes: 30, used_bytes: 100, limit_bytes: 100 },
  ...change,
});
const full = upload({ phase: 'error', errorStatus: 507, needsSpace: null, uploadId: null, projectId: null });

describe('the list', () => {
  it('has the largest project and the most freeing version first, and no project without a model', () => {
    const list = sortedProjects(usage([
      project('empty', 0, []),
      project('a', 5, [version(2)]),
      project('b', 9, [version(3), version(2, { freeable_bytes: 4 }), version(1)]),
    ]));
    expect(list.map((p) => [p.project_id, p.versions.map((v) => v.version)])).toEqual([['b', [2, 3, 1]], ['a', [2]]]);
  });

  it('says why something must stay', () => {
    const a = project('a', 9, [version(3), version(2, { in_use: true }), version(1)]);
    expect(a.versions.map((v) => versionBlock(a, v))).toEqual([
      expect.stringContaining('Latest'), expect.stringContaining('running simulation'), null,
    ]);
    const idle = { openProjectId: 'b', upload: null };
    expect(projectBlock(a, idle)).toContain('v2');
    const b = project('b', 9, [version(1)]);
    expect(projectBlock(b, idle)).toBeNull();
    expect(projectBlock(b, { ...idle, upload: upload() })).toContain('open');
    expect(projectBlock(b, { openProjectId: null, upload: upload({ projectId: 'b' }) })).toContain('into this project');
    expect(projectBlock(b, { ...idle, upload: upload({ phase: 'committed' }) })).toBeNull();
  });
});

describe('the selection', () => {
  it('takes single versions, and a project in place of its versions', () => {
    let selection = toggleVersion(toggleVersion(EMPTY_SELECTION, 'a', 1), 'b', 1);
    selection = toggleProject(selection, 'a');
    expect(selection).toEqual({ versions: [{ project_id: 'b', version: 1 }], project_ids: ['a'] });
    expect(isVersionSelected(selection, 'b', 1)).toBe(true);
    expect(toggleProject(toggleVersion(selection, 'b', 1), 'a')).toEqual(EMPTY_SELECTION);
  });

  it('loses what is gone or in use by now, and is the same object otherwise', () => {
    const selection: StorageSelection = {
      versions: [{ project_id: 'a', version: 1 }, { project_id: 'a', version: 2 }, { project_id: 'gone', version: 1 }],
      project_ids: ['b', 'c'],
    };
    const list = usage([
      project('a', 9, [version(3), version(2, { in_use: true }), version(1)]), project('b', 9, [version(1)]),
    ]);
    const kept = pruneSelection(selection, list, { openProjectId: null, upload: null });
    expect(kept).toEqual({ versions: [{ project_id: 'a', version: 1 }], project_ids: ['b'] });
    expect(pruneSelection(kept, list, { openProjectId: null, upload: null })).toBe(kept);
  });

  it('is named in full before it is deleted', () => {
    const list = usage([project('a', 9, [version(3), version(2), version(1)]), project('b', 9, [version(1)])]);
    const versions = [3, 1, 2].map((n) => ({ project_id: 'a', version: n }));
    expect(describeSelection({ versions, project_ids: ['b'] }, list)).toBe('v1, v2 and v3 of “A”; the whole project “B”');
  });
});

describe('room for the upload', () => {
  const other = { versions: [{ project_id: 'b', version: 1 }], project_ids: [] };

  it('is there when the freed bytes cover what the server asked for, with the usage of now', () => {
    expect(bytesStillNeeded(upload(), usage([]), EMPTY_SELECTION, 0)).toBe(30);
    expect(bytesStillNeeded(upload(), usage([]), other, 29)).toBe(1);
    expect(bytesStillNeeded(upload(), usage([]), other, 30)).toBe(0);
    expect(bytesStillNeeded(upload(), usage([], 70), EMPTY_SELECTION, 0)).toBe(0); // freed in another tab
  });

  it('needs one free byte when the upload was refused before it began', () => {
    expect(bytesStillNeeded(full, usage([]), EMPTY_SELECTION, 0)).toBe(1);
    expect(bytesStillNeeded(full, usage([]), other, 1)).toBe(0);
    expect(bytesStillNeeded(full, usage([], 120), other, 20)).toBe(1); // over a limit that was lowered
  });

  it('does not count the version twice that the import would have removed', () => {
    const versions = Array.from({ length: MODEL_VERSION.KEEP }, (_, i) => version(MODEL_VERSION.KEEP - i, { freeable_bytes: 8 }));
    const list = usage([project('a', 90, versions)]);
    const own = { versions: [{ project_id: 'a', version: 1 }], project_ids: [] };
    expect(bytesStillNeeded(upload(), list, own, 30)).toBe(8);
    expect(bytesStillNeeded(upload(), list, other, 30)).toBe(0);
    expect(bytesStillNeeded(upload(), usage([project('a', 90, versions.slice(1))]), own, 30)).toBe(0); // room for one more
  });
});

it('warns from 90 % of the limit', () => {
  expect([89, 90, 99, 100, 101].map((used) => usageLevel(usage([], used)))).toEqual([
    'normal', 'warning', 'warning', 'full', 'full',
  ]);
});
