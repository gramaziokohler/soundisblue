import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/services/api', () => ({ apiService: { setJobClientMeta: vi.fn(async () => undefined) } }));
vi.mock('@/store/modelStore', () => ({
  useModelStore: { getState: () => ({ project: { project_id: 'p1' } }) },
}));

import { getStoredJobs, isJobOfPage, jobProjectId, recordInflightJob } from './job-tracker';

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

describe('isJobOfPage', () => {
  it('gives a project page only the jobs of that project, old records included', () => {
    expect(isJobOfPage({ projectId: 'p1' }, 'p1')).toBe(true);
    expect(isJobOfPage({ modelId: 'p1' }, 'p1')).toBe(true);
    expect(isJobOfPage({ projectId: 'p2' }, 'p1')).toBe(false);
  });

  it('gives a job without a project to Home only', () => {
    expect(isJobOfPage(undefined, 'p1')).toBe(false);
    expect(isJobOfPage({ configId: 'sim_1' }, 'p1')).toBe(false);
    expect(isJobOfPage({ configId: 'sim_1' }, null)).toBe(true);
    expect(isJobOfPage({ projectId: 'p1' }, null)).toBe(false);
  });
});
