/**
 * Download function for `MeshCache.load`: a response may stop before the last mesh asked for, so it
 * pages until every hash has arrived.
 */

import type { MeshBatchFetcher } from '@/lib/model/mesh-cache';
import { parseMeshBatch } from '@/lib/model/mesh-format';

/** One `POST …/model/meshes` call; the API is injected. */
type MeshRequest = (projectId: string, hashes: string[], signal?: AbortSignal) => Promise<ArrayBuffer>;

/** Batches are a plain sequence of frames, so pages can be joined end to end. */
function joinPages(pages: ArrayBuffer[]): ArrayBuffer {
  if (pages.length === 1) return pages[0];
  const joined = new Uint8Array(pages.reduce((sum, page) => sum + page.byteLength, 0));
  let offset = 0;
  for (const page of pages) {
    joined.set(new Uint8Array(page), offset);
    offset += page.byteLength;
  }
  return joined.buffer;
}

/** Fetcher for the meshes of one project; throws when the server stops sending the meshes asked for. */
export function createMeshFetcher(request: MeshRequest, projectId: string, signal?: AbortSignal): MeshBatchFetcher {
  return async (hashes) => {
    const pages: ArrayBuffer[] = [];
    let missing = [...new Set(hashes)];
    while (missing.length > 0) {
      const page = await request(projectId, missing, signal);
      const received = parseMeshBatch(page);
      const left = missing.filter((hash) => !received.has(hash));
      if (left.length === missing.length) {
        throw new Error(`The server did not send ${left.length} of the model's meshes (first: ${left[0]})`);
      }
      pages.push(page);
      missing = left;
    }
    return joinPages(pages);
  };
}
