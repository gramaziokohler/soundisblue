/**
 * Pure helpers of the material picker (MaterialList): search and category filtering, chip labels,
 * band centres aligned with the coefficients, the absorption-curve path and keyboard stepping.
 */

import { CUSTOM_MATERIAL } from '@/utils/constants';

/** What the picker needs of a material. */
export interface FilterableMaterial {
  name: string;
  category?: string;
}

/** Categories present, in the order they first appear (empty names skipped). */
export function listCategories(materials: readonly FilterableMaterial[]): string[] {
  const seen = new Set<string>();
  for (const m of materials) if (m.category) seen.add(m.category);
  return [...seen];
}

/** Materials whose name contains `query` (case-insensitive) and that are in `category` (null = every category). */
export function filterMaterials<T extends FilterableMaterial>(
  materials: readonly T[],
  query: string,
  category: string | null,
): T[] {
  const q = query.trim().toLowerCase();
  return materials.filter(
    (m) => (category === null || m.category === category) && (q === '' || m.name.toLowerCase().includes(q)),
  );
}

/** Chip text of a category: the database names carry a qualifier in brackets ("Seating (2 seats per m2)"). */
export function categoryChipLabel(category: string): string {
  const cut = category.indexOf(' (');
  return (cut > 0 ? category.slice(0, cut) : category).trim();
}

/**
 * Centre frequency of each coefficient. Entries without matching `center_freqs` (the database lists
 * some six-band materials without them) read as the first octave bands from 125 Hz.
 */
export function materialBands(coeffs: readonly number[], centerFreqs: readonly number[] | undefined): number[] {
  if (centerFreqs && centerFreqs.length === coeffs.length) return [...centerFreqs];
  return CUSTOM_MATERIAL.CENTER_FREQS.slice(0, coeffs.length);
}

/** Axis label of a band: 125 -> "125", 1000 -> "1k", 2000 -> "2k". */
export function bandShortLabel(freq: number): string {
  return freq >= 1000 ? `${Number((freq / 1000).toFixed(1))}k` : `${freq}`;
}

/**
 * SVG path of an absorption curve in a `width` x `height` box with `pad` on every side:
 * bands spread evenly left to right, 0 at the bottom and 1 at the top. A single value is a flat line.
 */
export function sparklinePath(coeffs: readonly number[], width: number, height: number, pad: number): string {
  if (coeffs.length === 0) return '';
  const points = coeffs.length === 1 ? [coeffs[0], coeffs[0]] : coeffs;
  const innerW = width - 2 * pad;
  const innerH = height - 2 * pad;
  return points
    .map((a, i) => {
      const x = pad + (i * innerW) / (points.length - 1);
      const y = height - pad - Math.min(1, Math.max(0, a)) * innerH;
      return `${i === 0 ? 'M' : 'L'}${x.toFixed(1)} ${y.toFixed(1)}`;
    })
    .join('');
}

/** Next highlighted id when the arrow keys move through `ids` (stops at both ends; none yet -> first or last). */
export function stepHighlight(ids: readonly string[], current: string | null, delta: 1 | -1): string | null {
  if (ids.length === 0) return null;
  const at = current === null ? -1 : ids.indexOf(current);
  if (at === -1) return delta === 1 ? ids[0] : ids[ids.length - 1];
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))];
}
