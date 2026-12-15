import { describe, expect, it, vi } from 'vitest';
import { MeshCache } from '@/lib/model/mesh-cache';
import { createMeshFetcher } from '@/lib/model/mesh-fetcher';
import { parseMeshBatch } from '@/lib/model/mesh-format';
import { encodeBatch, encodeBlob, hashOf } from '@/lib/model/mesh-test-encoding';
import { testObject } from '@/lib/model/manifest-test-fixtures';

const blob = (x: number) => encodeBlob([x, 0, 0, 1, 0, 0, 0, 1, 0], [0, 1, 2]);
const hashes = [1, 2, 3, 4, 5].map(hashOf);

/** Server that sends at most `limit` meshes per response, in the order asked. */
const pagingServer = (limit: number) =>
  vi.fn(async (_projectId: string, asked: string[]) =>
    encodeBatch(asked.slice(0, limit).map((hash) => [hash, blob(Number.parseInt(hash, 16))])));

describe('createMeshFetcher', () => {
  it('asks again for what is missing until every mesh has arrived', async () => {
    const request = pagingServer(2);
    const batch = await createMeshFetcher(request, 'p1')(hashes);
    expect([...parseMeshBatch(batch).keys()]).toEqual(hashes);
    expect(request.mock.calls.map(([, asked]) => asked)).toEqual([hashes, hashes.slice(2), hashes.slice(4)]);
  });

  it('feeds MeshCache.load with the joined pages', async () => {
    const cache = new MeshCache();
    await cache.load(hashes.map((hash) => testObject(hash)), createMeshFetcher(pagingServer(1), 'p1'));
    expect(hashes.map((hash) => cache.copy(hash)?.positions[0])).toEqual([1, 2, 3, 4, 5]);
  });

  it('asks for a repeated hash once and passes project and signal on', async () => {
    const request = pagingServer(9);
    const { signal } = new AbortController();
    await createMeshFetcher(request, 'p1', signal)([hashes[0], hashes[0]]);
    expect(request.mock.calls).toEqual([['p1', [hashes[0]], signal]]);
  });

  it('fails with the hash the server does not send, instead of asking for ever', async () => {
    const request = vi.fn(async () => encodeBatch([[hashes[0], blob(1)]]));
    await expect(createMeshFetcher(request, 'p1')(hashes.slice(0, 2))).rejects.toThrow(hashes[1]);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
