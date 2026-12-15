import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from '@/services/api';
import { API_BASE_URL } from '@/utils/constants';

const fetchMock = vi.fn<typeof fetch>();
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

describe('project client', () => {
  it('sends a part as raw bytes with credentials and the signal', async () => {
    fetchMock.mockResolvedValueOnce(json({}));
    const body = new Blob(['abcd']);
    const { signal } = new AbortController();
    await apiService.putUploadPart('u1', 2, body, signal);
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(`${API_BASE_URL}/api/uploads/u1/parts/2`);
    expect(options).toMatchObject({ method: 'PUT', credentials: 'include' });
    expect(options?.body).toBe(body);
    expect(options?.signal).toBe(signal);
  });

  it('returns mesh batches as raw bytes', async () => {
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array([1, 2, 3])));
    const bytes = await apiService.getModelMeshes('p1', ['h1']);
    expect([...new Uint8Array(bytes)]).toEqual([1, 2, 3]);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', body: '{"hashes":["h1"]}', credentials: 'include' });
  });

  it.each<[string, () => Promise<unknown>, string, string]>([
    ['projects', () => apiService.listProjects(), 'GET', '/api/projects'],
    ['create', () => apiService.createProject('Hall'), 'POST', '/api/projects'],
    ['rename', () => apiService.updateProject('p1', { name: 'Hall' }), 'PATCH', '/api/projects/p1'],
    ['delete', () => apiService.deleteProject('p1'), 'DELETE', '/api/projects/p1'],
    ['head manifest', () => apiService.getModelManifest('p1'), 'GET', '/api/projects/p1/model'],
    ['older manifest', () => apiService.getModelManifest('p1', 3), 'GET', '/api/projects/p1/model?revision=3'],
    ['versions', () => apiService.getProjectVersions('p1'), 'GET', '/api/projects/p1/model/versions'],
    ['restore', () => apiService.restoreProjectVersion('p1', 2), 'POST', '/api/projects/p1/model/versions/2/restore'],
    ['delete version', () => apiService.deleteProjectVersion('p1', 2), 'DELETE', '/api/projects/p1/model/versions/2'],
    ['impact', () => apiService.getModelRevisionImpact('p1', {
      from_revision: 1, to_revision: 2, tolerance: { distance_m: 0, angle_deg: 0, area_ratio: 0 }, region: null, points: [],
    }), 'POST', '/api/projects/p1/model/impact'],
    ['re-import', () => apiService.reimportModel('p1', { import_units: 'cm' }), 'POST', '/api/projects/p1/model/reimport'],
    ['complete', () => apiService.completeUpload('u1'), 'POST', '/api/uploads/u1/complete'],
    ['storage', () => apiService.getStorageUsage(), 'GET', '/api/storage'],
    ['free', () => apiService.freeStorage({ versions: [], project_ids: ['p1'], dry_run: true }), 'POST', '/api/storage/free'],
  ])('calls the route of: %s', async (_name, call, method, path) => {
    fetchMock.mockResolvedValueOnce(json({ answer: 1 }));
    expect(await call()).toEqual({ answer: 1 });
    const [url, options] = fetchMock.mock.calls[0];
    expect([options?.method ?? 'GET', url]).toEqual([method, `${API_BASE_URL}${path}`]);
  });

  it('discards an upload, whose answer has no body', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await apiService.discardUpload('u1')).toBeUndefined();
    expect(fetchMock.mock.calls[0]).toMatchObject([`${API_BASE_URL}/api/uploads/u1`, { method: 'DELETE' }]);
  });

  it('maps an import job', async () => {
    fetchMock.mockResolvedValueOnce(json({
      job_id: 'j', type: 'model_import', status: 'running', progress: 10, status_text: 'Reading', queue_position: null,
      queue_total: null, partial: null, error: null,
    }));
    expect(await apiService.getModelImportJob('j')).toEqual({
      status: 'running', progress: 10, status_text: 'Reading', queue_position: null, queue_total: null, result: null, error: null,
    });
  });

  it('keeps status and text of a refusal', async () => {
    fetchMock.mockResolvedValueOnce(json({ detail: 'Your model storage is full.' }, 507));
    await expect(apiService.startUpload({ kind: 'model', file_name: 'a.obj', size: 1 }))
      .rejects.toMatchObject({ status: 507, message: 'Your model storage is full.' });
  });

  it.each([
    ['a validation error', json({ detail: [{ msg: 'Field required' }] }, 422), 422],
    ['a proxy page', new Response('<html>Bad gateway</html>', { status: 502 }), 502],
  ])('has a readable text for %s', async (_name, response, status) => {
    fetchMock.mockResolvedValueOnce(response);
    await expect(apiService.listProjects())
      .rejects.toMatchObject({ status, message: `List projects failed (HTTP ${status})` });
  });

  it('gives a lost connection the status null, and an abort its own error', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(apiService.getUpload('u1')).rejects.toMatchObject({ status: null });
    fetchMock.mockRejectedValueOnce(new DOMException('stopped', 'AbortError'));
    await expect(apiService.getUpload('u1')).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('opens the event stream with the session cookie', () => {
    const opened = vi.fn();
    vi.stubGlobal('EventSource', class { constructor(...args: unknown[]) { opened(...args); } });
    apiService.openProjectEvents('p1');
    expect(opened).toHaveBeenCalledWith(`${API_BASE_URL}/api/projects/p1/events`, { withCredentials: true });
  });
});
