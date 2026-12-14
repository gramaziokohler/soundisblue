/** Test helper: the writer's side of the formats in mesh-format.ts (the backend's job in the app). */

export const hashOf = (n: number) => n.toString(16).padStart(32, '0');

export function encodeBlob(positions: number[], indices: number[]): Uint8Array {
  const blob = new Uint8Array(12 + positions.length * 8 + indices.length * 4);
  const view = new DataView(blob.buffer);
  blob.set(new TextEncoder().encode('SBM1'));
  view.setUint32(4, positions.length / 3, true);
  view.setUint32(8, indices.length / 3, true);
  positions.forEach((value, i) => view.setFloat64(12 + i * 8, value, true));
  indices.forEach((value, i) => view.setUint32(12 + positions.length * 8 + i * 4, value, true));
  return blob;
}

export function encodeBatch(blobs: [string, Uint8Array][]): ArrayBuffer {
  const bytes = new Uint8Array(blobs.reduce((sum, [, blob]) => sum + 20 + blob.length, 0));
  const view = new DataView(bytes.buffer);
  let offset = 0;
  for (const [hash, blob] of blobs) {
    for (let i = 0; i < 16; i++) bytes[offset + i] = Number.parseInt(hash.slice(2 * i, 2 * i + 2), 16);
    view.setUint32(offset + 16, blob.length, true);
    bytes.set(blob, offset + 20);
    offset += 20 + blob.length;
  }
  return bytes.buffer;
}
