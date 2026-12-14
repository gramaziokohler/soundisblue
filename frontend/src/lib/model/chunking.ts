/**
 * Chunking rule for local models: every object belongs to one bucket, each bucket is one viewer
 * subtree, and an in-place update reloads only the buckets that hold a changed object.
 *
 * The bucket depends on the object id alone, so an object stays in its bucket across revisions.
 */

import { MODEL_CHUNK } from '@/utils/constants';

const FNV1A_OFFSET_BASIS = 0x811c9dc5;
const FNV1A_PRIME = 0x01000193;

/** 32-bit FNV-1a hash of a string's UTF-16 code units (ids are ASCII GUIDs). */
export function fnv1a(text: string): number {
  let hash = FNV1A_OFFSET_BASIS;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, FNV1A_PRIME);
  }
  return hash >>> 0;
}

/**
 * Number of buckets for a model, fixed for the viewer session. Objects count as well as triangles:
 * a block-heavy .3dm has tens of thousands of light objects, each with its own reload cost.
 */
export function chunkCount(triangleCount: number, objectCount: number): number {
  const wanted = Math.ceil(
    triangleCount / MODEL_CHUNK.TRIANGLES_PER_CHUNK + objectCount / MODEL_CHUNK.OBJECTS_PER_CHUNK,
  );
  return Math.min(MODEL_CHUNK.MAX_CHUNKS, Math.max(MODEL_CHUNK.MIN_CHUNKS, wanted));
}

/** Bucket index (0 … k − 1) of an object. */
export function bucketOf(objectId: string, k: number): number {
  return fnv1a(objectId) % k;
}

/** The objects of each of the `k` buckets, in their given order. */
export function groupByBucket<T extends { id: string }>(objects: readonly T[], k: number): T[][] {
  const buckets: T[][] = Array.from({ length: k }, () => []);
  for (const object of objects) buckets[bucketOf(object.id, k)].push(object);
  return buckets;
}

/** Viewer resource id (subtree id) of one bucket at one revision. */
export function bucketResourceId(projectId: string, bucket: number, revision: number): string {
  return `sib:${projectId}:c${bucket}:r${revision}`;
}
