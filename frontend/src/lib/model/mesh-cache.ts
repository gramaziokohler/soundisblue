/**
 * Pristine mesh arrays by content hash. The viewer's converter consumes its input (it scales
 * positions in place and drops the arrays after batching), so callers always get fresh copies.
 */

import { decodeMeshBlob, parseMeshBatch, planMeshRequests, type MeshData } from '@/lib/model/mesh-format';
import type { ModelObject } from '@/lib/model/model-types';

/** Downloads one batch of blobs: the body of `POST …/model/meshes` for these hashes. */
export type MeshBatchFetcher = (hashes: string[]) => Promise<ArrayBuffer>;

export class MeshCache {
  private readonly meshes = new Map<string, MeshData>();

  get size(): number {
    return this.meshes.size;
  }

  has(hash: string): boolean {
    return this.meshes.has(hash);
  }

  /** Takes ownership of the arrays: the caller must not modify them afterwards. */
  set(hash: string, mesh: MeshData): void {
    this.meshes.set(hash, mesh);
  }

  /** Fresh copies of a mesh, or null when the hash is not cached. */
  copy(hash: string): MeshData | null {
    const mesh = this.meshes.get(hash);
    if (!mesh) return null;
    return { positions: mesh.positions.slice(), indices: mesh.indices.slice() };
  }

  /**
   * Download the meshes of `objects` that are not cached yet, one batch at a time. Batches that
   * arrived before a failure stay cached. `onProgress` gets the number of objects whose mesh is here.
   */
  async load(
    objects: readonly ModelObject[],
    fetchBatch: MeshBatchFetcher,
    onProgress?: (done: number, total: number) => void,
  ): Promise<void> {
    const report = () => onProgress?.(objects.filter((object) => this.meshes.has(object.mesh)).length, objects.length);
    const missing = objects.filter((object) => !this.meshes.has(object.mesh));
    report();
    for (const hashes of planMeshRequests(missing)) {
      const blobs = parseMeshBatch(await fetchBatch(hashes));
      for (const hash of hashes) {
        const blob = blobs.get(hash);
        if (!blob) throw new Error(`Mesh ${hash} is missing from the response`);
        this.meshes.set(hash, decodeMeshBlob(blob));
      }
      report();
    }
  }

  /** Eviction rule: keep the meshes of the loaded objects, drop the rest. */
  retain(objects: Iterable<Pick<ModelObject, 'mesh'>>): void {
    const keep = new Set<string>();
    for (const object of objects) keep.add(object.mesh);
    for (const hash of this.meshes.keys()) {
      if (!keep.has(hash)) this.meshes.delete(hash);
    }
  }
}
