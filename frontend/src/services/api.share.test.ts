import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiService } from '@/services/api';
import { useShareViewStore } from '@/store/shareViewStore';
import { API_BASE_URL } from '@/utils/constants';

const fetchMock = vi.fn<typeof fetch>();
const called = () => fetchMock.mock.calls.map(([url, options]) => [options?.method ?? 'GET', url]);

beforeEach(() => {
  fetchMock.mockReset().mockImplementation(async () => new Response('{}'));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => useShareViewStore.setState({ isShareView: false, shareId: null }));

describe('the share link of a project', () => {
  it.each<[string, () => Promise<unknown>, string, string]>([
    ['read', () => apiService.getShareLink('p1'), 'GET', '/api/projects/p1/share'],
    ['create', () => apiService.createShareLink('p1'), 'POST', '/api/projects/p1/share'],
    ['regenerate', () => apiService.regenerateShareLink('p1'), 'POST', '/api/projects/p1/share/regenerate'],
    ['revoke', () => apiService.revokeShareLink('p1'), 'DELETE', '/api/projects/p1/share'],
  ])('calls the owner route to %s it', async (_name, call, method, path) => {
    await call();
    expect(called()).toEqual([[method, `${API_BASE_URL}${path}`]]);
  });
});

describe('the share view', () => {
  const base = `${API_BASE_URL}/api/public/share/s%2F1`;

  it('reads the scene, the head manifest and the meshes of the link only', async () => {
    useShareViewStore.getState().enterShareView('s/1');
    await apiService.loadSharedSoundscape('s/1');
    await apiService.getModelManifest('p1', 3);
    await apiService.getModelMeshes('p1', ['h1']);
    expect(called()).toEqual([['GET', base], ['GET', `${base}/model`], ['POST', `${base}/model/meshes`]]);
  });

  it('says why a link does not open', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{"detail":"This share link does not exist"}', { status: 404 }));
    await expect(apiService.loadSharedSoundscape('s1')).rejects.toMatchObject({
      message: 'This share link does not exist', status: 404,
    });
  });

  it('calls no route of the owner', async () => {
    useShareViewStore.getState().enterShareView('s1');
    await expect(apiService.getProjectVersions('p1')).rejects.toThrow();
    await expect(apiService.createShareLink('p1')).rejects.toThrow();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
