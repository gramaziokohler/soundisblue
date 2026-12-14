import { describe, expect, it } from 'vitest';
import { blobSize, decodeMeshBlob, parseMeshBatch, planMeshRequests } from '@/lib/model/mesh-format';
import { MODEL_MESH } from '@/utils/constants';
import { encodeBatch, encodeBlob, hashOf } from '@/lib/model/mesh-test-encoding';

const POSITIONS = [500_000.001, 0, 0, 1, 0, 0, 0, 1, 0];

describe('decodeMeshBlob', () => {
  it('reads double-precision positions and triangle indices, also from an unaligned view', () => {
    const blob = encodeBlob(POSITIONS, [0, 1, 2]);
    const shifted = new Uint8Array(blob.length + 1);
    shifted.set(blob, 1);
    for (const bytes of [blob, shifted.subarray(1)]) {
      const mesh = decodeMeshBlob(bytes);
      expect(Array.from(mesh.positions)).toEqual(POSITIONS);
      expect(Array.from(mesh.indices)).toEqual([0, 1, 2]);
    }
  });

  it('copies the arrays out of the blob', () => {
    const blob = encodeBlob(POSITIONS, [0, 1, 2]);
    const mesh = decodeMeshBlob(blob);
    blob.fill(0);
    expect(mesh.positions[0]).toBe(500_000.001);
  });

  it('has the size the backend writes', () => {
    expect(encodeBlob(POSITIONS, [0, 1, 2])).toHaveLength(blobSize(3, 1));
    expect(blobSize(8, 12)).toBe(12 + 8 * 24 + 12 * 12);
  });

  it('rejects a wrong magic', () => {
    const blob = encodeBlob(POSITIONS, [0, 1, 2]);
    blob[0] = 0;
    expect(() => decodeMeshBlob(blob)).toThrow('magic');
  });

  it('rejects truncated and overlong data', () => {
    const blob = encodeBlob(POSITIONS, [0, 1, 2]);
    expect(() => decodeMeshBlob(blob.subarray(0, 8))).toThrow('Truncated');
    expect(() => decodeMeshBlob(blob.subarray(0, blob.length - 1))).toThrow('announces');
    expect(() => decodeMeshBlob(new Uint8Array([...blob, 0]))).toThrow('announces');
  });

  it('rejects an index out of range and a non-finite position', () => {
    expect(() => decodeMeshBlob(encodeBlob(POSITIONS, [0, 1, 3]))).toThrow('out of range');
    expect(() => decodeMeshBlob(encodeBlob([Number.NaN, ...POSITIONS.slice(1)], [0, 1, 2]))).toThrow('finite');
  });
});

describe('parseMeshBatch', () => {
  const first = encodeBlob(POSITIONS, [0, 1, 2]);
  const second = encodeBlob(POSITIONS, [2, 1, 0]);

  it('returns every blob under its hash', () => {
    const blobs = parseMeshBatch(encodeBatch([[hashOf(1), first], [hashOf(0xab), second]]));
    expect([...blobs.keys()]).toEqual([hashOf(1), hashOf(0xab)]);
    expect(blobs.get(hashOf(1))).toEqual(first);
    expect(blobs.get(hashOf(0xab))).toEqual(second);
  });

  it('reads an empty response', () => {
    expect(parseMeshBatch(new ArrayBuffer(0)).size).toBe(0);
  });

  it('rejects a response cut inside a header or a blob', () => {
    const batch = encodeBatch([[hashOf(1), first]]);
    expect(() => parseMeshBatch(batch.slice(0, 10))).toThrow('Truncated');
    expect(() => parseMeshBatch(batch.slice(0, batch.byteLength - 1))).toThrow('Truncated');
  });
});

describe('planMeshRequests', () => {
  const object = (mesh: string, n_triangles: number) => ({ mesh, n_vertices: 0, n_triangles });
  const frame = (triangles: number) => 20 + blobSize(0, triangles);

  it('keeps every request within the limit, in order', () => {
    const objects = [object('a', 10), object('b', 10), object('c', 10)];
    expect(planMeshRequests(objects, 2 * frame(10))).toEqual([['a', 'b'], ['c']]);
    expect(planMeshRequests(objects, 2 * frame(10) - 1)).toEqual([['a'], ['b'], ['c']]);
  });

  it('asks each hash once and gives an oversized blob its own request', () => {
    const objects = [object('a', 1), object('big', 1000), object('a', 1), object('b', 1)];
    expect(planMeshRequests(objects, frame(10))).toEqual([['a'], ['big'], ['b']]);
  });

  it('asks nothing for no objects', () => {
    expect(planMeshRequests([])).toEqual([]);
  });

  it('splits a large model at 64 MB by default', () => {
    expect(MODEL_MESH.BATCH_MAX_BYTES).toBe(64 * 1024 * 1024);
    const objects = Array.from({ length: 10 }, (_, i) => ({ mesh: `m${i}`, n_vertices: 500_000, n_triangles: 500_000 }));
    const requests = planMeshRequests(objects);
    expect(requests.map((request) => request.length)).toEqual([3, 3, 3, 1]);
    for (const request of requests) {
      expect(request.length * (20 + blobSize(500_000, 500_000))).toBeLessThanOrEqual(MODEL_MESH.BATCH_MAX_BYTES);
    }
  });
});
