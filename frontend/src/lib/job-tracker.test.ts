import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/api', () => ({ apiService: { setJobClientMeta: vi.fn(async () => undefined) } }));
vi.mock('@/store/modelStore', () => ({
  useModelStore: { getState: () => ({ project: { project_id: 'p1' } }) },
}));

import { getStoredJobs, jobProjectId, recordInflightJob } from './job-tracker';

const STORAGE_KEY = 'soundisblue-inflight-jobs';

function stubLocalStorage(): Map<string, string> {
  const items = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => void items.set(key, value),
    removeItem: (key: string) => void items.delete(key),
  });
  return items;
}

describe('in-flight job records', () => {
  let items: Map<string, string>;
  beforeEach(() => {
    items = stubLocalStorage();
  });

  it('stamps a new record with the project id', () => {
    recordInflightJob('j1', 'pyroom', { configId: 'sim_1' });
    const [record] = getStoredJobs();
    expect(record.meta).toEqual({ configId: 'sim_1', projectId: 'p1' });
    expect(jobProjectId(record.meta)).toBe('p1');
  });

  it('still finds the project of an entry written before the rename (meta.modelId)', () => {
    const old = { jobId: 'j0', jobType: 'pyroom', timestamp: Date.now(), meta: { modelId: 'p1', configId: 'sim_1' } };
    items.set(STORAGE_KEY, JSON.stringify([old]));
    const [record] = getStoredJobs();
    expect(record.jobId).toBe('j0');
    expect(jobProjectId(record.meta)).toBe('p1');
  });

  it('a record without a project names none', () => {
    expect(jobProjectId(undefined)).toBeUndefined();
    expect(jobProjectId({ configId: 'sim_1' })).toBeUndefined();
  });
});
