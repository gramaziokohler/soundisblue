import { describe, expect, it } from 'vitest';
import type { ModelStoreState } from '@/store/modelStore';
import { formatBytes, formatUsage } from '@/utils/formatBytes';
import { uploadProblem } from './upload-problem';

type Upload = NonNullable<ModelStoreState['upload']>;
const upload = (changes: Partial<Upload>): Upload => ({
  phase: 'error', kind: 'model', fileName: 'hall.3dm', isReimport: false, createsProject: false, projectId: null, uploadId: null, sentBytes: 0, totalBytes: 0, jobId: null,
  job: null, needsSpace: null, result: null, error: null, errorStatus: null, ...changes,
});
const GB = 1024 ** 3;

describe('uploadProblem', () => {
  it('names the sizes when the model does not fit', () => {
    const needsSpace = { status: 'needs_space', needed_bytes: 2 * GB, used_bytes: 9 * GB, limit_bytes: 10 * GB };
    expect(uploadProblem(upload({ phase: 'needs_space', needsSpace: needsSpace as Upload['needsSpace'] })))
      .toMatch(/hall\.3dm.*2\.0 GB.*9\.0 GB of 10\.0 GB.*Delete versions or projects/);
  });
  it('explains a full storage, and passes on every other reason', () => {
    expect(uploadProblem(upload({ error: 'x', errorStatus: 507 }))).toMatch(/storage is full/);
    expect(uploadProblem(upload({ error: 'No objects with geometry.' }))).toBe(
      '“hall.3dm” could not be imported: No objects with geometry.');
  });
  it('says nothing after a cancelled or finished upload', () => {
    expect(uploadProblem(null)).toBeNull();
    expect(uploadProblem(upload({ phase: 'committed' }))).toBeNull();
  });
});

it('formatUsage names the unit once', () => {
  expect(formatUsage(6.2 * GB, 10 * GB)).toBe('6.2 of 10 GB');
  expect(formatUsage(5.3 * 1024 ** 2, 10 * GB)).toBe('5.3 MB of 10 GB');
  expect(formatUsage(0, 2.5 * GB)).toBe('0 B of 2.5 GB');
});

it('formatBytes keeps numbers short', () => {
  expect([0, 830, 1024, 23_488_102, 3 * GB].map(formatBytes)).toEqual(['0 B', '830 B', '1.0 KB', '22.4 MB', '3.0 GB']);
});
