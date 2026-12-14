/**
 * Binary formats of the model geometry, as the backend writes them.
 *
 * Mesh blob `SBM1` (`backend/utils/model_mesh.py`), little-endian: `'SBM1'`, `uint32 nV`, `uint32 nT`,
 * `float64[nV*3]` positions in metres (Z up), `uint32[nT*3]` triangles.
 *
 * Batch download (`POST …/model/meshes`), per blob: 16-byte hash, `uint32` length, the blob.
 */

import type { ModelObject } from '@/lib/model/model-types';
import { MODEL_MESH } from '@/utils/constants';

export interface MeshData {
  /** Flat xyz coordinates; double precision, so models far from the origin stay exact. */
  positions: Float64Array;
  /** Flat triangle indices, three per triangle. */
  indices: Uint32Array;
}

const UINT32_BYTES = Uint32Array.BYTES_PER_ELEMENT;
const BLOB_HEADER_BYTES = MODEL_MESH.MAGIC.length + 2 * UINT32_BYTES;
const VERTEX_BYTES = 3 * Float64Array.BYTES_PER_ELEMENT;
const TRIANGLE_BYTES = 3 * UINT32_BYTES;
const FRAME_HEADER_BYTES = MODEL_MESH.HASH_BYTES + UINT32_BYTES;

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** Size of the blob of a mesh. */
export function blobSize(vertexCount: number, triangleCount: number): number {
  return BLOB_HEADER_BYTES + vertexCount * VERTEX_BYTES + triangleCount * TRIANGLE_BYTES;
}

/**
 * Arrays of one blob, copied out of `blob`; throws when it is not a valid mesh.
 * The arrays are read in the platform's byte order: every supported browser is little-endian.
 */
export function decodeMeshBlob(blob: Uint8Array): MeshData {
  if (blob.length < BLOB_HEADER_BYTES) throw new Error('Truncated mesh blob');
  for (let i = 0; i < MODEL_MESH.MAGIC.length; i++) {
    if (blob[i] !== MODEL_MESH.MAGIC.charCodeAt(i)) throw new Error('Not a mesh blob (wrong magic)');
  }
  const view = viewOf(blob);
  const vertexCount = view.getUint32(MODEL_MESH.MAGIC.length, true);
  const triangleCount = view.getUint32(MODEL_MESH.MAGIC.length + UINT32_BYTES, true);
  const expected = blobSize(vertexCount, triangleCount);
  if (blob.length !== expected) {
    throw new Error(`Mesh blob has length ${blob.length}, its header announces ${expected}`);
  }

  // `slice` gives an aligned buffer of its own: the 12-byte header leaves the doubles unaligned.
  const indexStart = BLOB_HEADER_BYTES + vertexCount * VERTEX_BYTES;
  const positions = new Float64Array(new Uint8Array(blob.subarray(BLOB_HEADER_BYTES, indexStart)).buffer);
  const indices = new Uint32Array(new Uint8Array(blob.subarray(indexStart)).buffer);
  if (!positions.every(Number.isFinite)) throw new Error('Mesh positions must be finite');
  if (indices.some((index) => index >= vertexCount)) {
    throw new Error(`Mesh triangle index out of range (the mesh has ${vertexCount} vertices)`);
  }
  return { positions, indices };
}

/** Blobs of a batch response by hash; views into `buffer`, not copies. */
export function parseMeshBatch(buffer: ArrayBuffer): Map<string, Uint8Array> {
  const bytes = new Uint8Array(buffer);
  const view = new DataView(buffer);
  const blobs = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset < bytes.length) {
    const start = offset + FRAME_HEADER_BYTES;
    if (start > bytes.length) throw new Error('Truncated mesh batch');
    const hash = Array.from(bytes.subarray(offset, offset + MODEL_MESH.HASH_BYTES), (byte) =>
      byte.toString(16).padStart(2, '0'),
    ).join('');
    const end = start + view.getUint32(offset + MODEL_MESH.HASH_BYTES, true);
    if (end > bytes.length) throw new Error('Truncated mesh batch');
    blobs.set(hash, bytes.subarray(start, end));
    offset = end;
  }
  return blobs;
}

type MeshSize = Pick<ModelObject, 'mesh' | 'n_vertices' | 'n_triangles'>;

/**
 * Hashes of `objects` split into requests whose responses stay within `maxBytes`. Each hash is
 * asked once; a blob larger than the limit gets a request of its own.
 */
export function planMeshRequests(
  objects: Iterable<MeshSize>,
  maxBytes: number = MODEL_MESH.BATCH_MAX_BYTES,
): string[][] {
  const requests: string[][] = [];
  const planned = new Set<string>();
  let current: string[] = [];
  let currentBytes = 0;
  for (const { mesh, n_vertices, n_triangles } of objects) {
    if (planned.has(mesh)) continue;
    planned.add(mesh);
    const bytes = FRAME_HEADER_BYTES + blobSize(n_vertices, n_triangles);
    if (current.length > 0 && currentBytes + bytes > maxBytes) {
      requests.push(current);
      current = [];
      currentBytes = 0;
    }
    current.push(mesh);
    currentBytes += bytes;
  }
  if (current.length > 0) requests.push(current);
  return requests;
}
