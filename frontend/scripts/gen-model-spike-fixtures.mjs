/**
 * Writes the JSON fixtures of the local-models viewer spike (`?spike=1`) to public/spike/
 * (gitignored). Run from frontend/: node scripts/gen-model-spike-fixtures.mjs
 */

import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'spike');
const SPACING_M = 3;

/** segments² × 2 triangles per object. */
const FIXTURES = [
  { name: 'stress', objects: 600, segments: 16 }, // 307 200 triangles (plan §2.8 measurement)
  { name: 'usual', objects: 360, segments: 5 }, // 18 000 triangles (object count of scene d6aae1de14)
  { name: 'large', objects: 2400, segments: 16 }, // 1 228 800 triangles: several batches per bucket at K = 1
  // Real .3dm files expand to 18 000 - 38 000 objects (parser spike S0.3).
  { name: 'many20k', objects: 20_000, segments: 6 }, // 1 440 000 triangles
  { name: 'many40k', objects: 40_000, segments: 5 }, // 2 000 000 triangles
  { name: 'many40k-light', objects: 40_000, segments: 3 }, // 720 000 triangles: few triangles, many objects
];

/** Deterministic GUID, so ids (and buckets) are the same on every run. */
function guid(seed) {
  const h = createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Closed bumpy sphere around a centre. */
function blob(segments, [cx, cy, cz]) {
  const positions = [];
  const indices = [];
  for (let i = 0; i <= segments; i++) {
    const theta = (Math.PI * i) / segments;
    for (let j = 0; j <= segments; j++) {
      const phi = (2 * Math.PI * j) / segments;
      const r = 1 + 0.15 * Math.sin(3 * phi) * Math.sin(theta);
      positions.push(
        +(cx + r * Math.sin(theta) * Math.cos(phi)).toFixed(4),
        +(cy + r * Math.sin(theta) * Math.sin(phi)).toFixed(4),
        +(cz + r * Math.cos(theta)).toFixed(4),
      );
    }
  }
  const row = segments + 1;
  for (let i = 0; i < segments; i++) {
    for (let j = 0; j < segments; j++) {
      const a = i * row + j;
      indices.push(a, a + row, a + 1, a + 1, a + row, a + row + 1);
    }
  }
  return { positions, indices };
}

mkdirSync(OUT_DIR, { recursive: true });
for (const { name, objects: count, segments } of FIXTURES) {
  const side = Math.ceil(Math.sqrt(count));
  const objects = Array.from({ length: count }, (_, i) => {
    const mesh = blob(segments, [(i % side) * SPACING_M, Math.floor(i / side) * SPACING_M, 1]);
    const hash = createHash('sha256').update(JSON.stringify(mesh)).digest('hex');
    return { id: guid(`${name}:${i}`), name: `Object ${i}`, hash, ...mesh };
  });
  const triangles = count * segments * segments * 2;
  writeFileSync(join(OUT_DIR, `${name}.json`), JSON.stringify({ project_id: `spike-${name}`, objects }));
  console.log(`${name}.json: ${count} objects, ${triangles} triangles`);
}
