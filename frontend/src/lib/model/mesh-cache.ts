/**
 * Pristine mesh arrays by content hash. The viewer's converter consumes its input (it scales
 * positions in place and drops the arrays after batching), so callers always get fresh copies.
 */

export interface MeshData {
  /** Flat xyz coordinates. */
  positions: Float32Array;
  /** Flat triangle indices, three per triangle. */
  indices: Uint32Array;
}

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

  /** Drop every mesh whose hash is not in `keep` (meshes of replaced revisions). */
  prune(keep: ReadonlySet<string>): void {
    for (const hash of this.meshes.keys()) {
      if (!keep.has(hash)) this.meshes.delete(hash);
    }
  }
}
