// Helper Functions

/**
 * Read a CSS custom property at runtime and return its hex value as a Three.js-compatible number.
 * Call only in browser context (not SSR).
 */
export function getCssColorHex(cssVar: string): number {
  const val = getComputedStyle(document.documentElement)
    .getPropertyValue(cssVar).trim().replace('#', '');
  return parseInt(val, 16);
}

/**
 * Read a CSS custom property at runtime and return the trimmed string
 * (e.g. `#rrggbb`). Call only in browser context (not SSR).
 */
export function getCssColorString(cssVar: string): string {
  if (typeof document === 'undefined') return '';
  return getComputedStyle(document.documentElement).getPropertyValue(cssVar).trim();
}

/**
 * Generate a gradient color for acoustic materials based on absorption coefficient.
 * Reads gradient stops from CSS custom properties (--color-material-start/mid/end)
 * at call time; falls back to the original values for SSR.
 *
 * @param absorption - Absorption coefficient (0-1)
 * @returns Hex color string
 */
export function getMaterialColorByAbsorption(absorption: number): string {
  if (typeof absorption !== 'number' || isNaN(absorption)) {
    console.warn('[getMaterialColorByAbsorption] Invalid absorption value:', absorption, 'Using default color');
    const root = typeof document !== 'undefined' ? document.documentElement : null;
    return root ? getComputedStyle(root).getPropertyValue('--color-secondary-hover').trim() || '#5c5f66' : '#5c5f66';
  }

  const ratio = Math.max(0, Math.min(1, absorption));

  const root = typeof document !== 'undefined' ? document.documentElement : null;
  const cssHex = (varName: string, fallback: string): string => {
    if (!root) return fallback;
    return getComputedStyle(root).getPropertyValue(varName).trim().replace('#', '') || fallback;
  };

  let startHex: string;
  let endHex: string;
  let localRatio: number;

  if (ratio < 0.5) {
    startHex = cssHex('--color-material-start', '67bfb4');
    endHex = cssHex('--color-material-mid', 'ffbf6d');
    localRatio = ratio * 2;
  } else {
    startHex = cssHex('--color-material-mid', 'ffbf6d');
    endHex = cssHex('--color-material-end', 'eb5c52');
    localRatio = (ratio - 0.5) * 2;
  }

  const r1 = parseInt(startHex.substring(0, 2), 16);
  const g1 = parseInt(startHex.substring(2, 4), 16);
  const b1 = parseInt(startHex.substring(4, 6), 16);

  const r2 = parseInt(endHex.substring(0, 2), 16);
  const g2 = parseInt(endHex.substring(2, 4), 16);
  const b2 = parseInt(endHex.substring(4, 6), 16);

  const r = Math.round(r1 + (r2 - r1) * localRatio);
  const g = Math.round(g1 + (g2 - g1) * localRatio);
  const b = Math.round(b1 + (b2 - b1) * localRatio);

  return `#${r.toString(16).padStart(2, '0')}${g.toString(16).padStart(2, '0')}${b.toString(16).padStart(2, '0')}`;
}

/**
 * Triangulate faces into triangle indices
 * @param faces - Array of face vertex indices
 * @returns Array of triangle vertex indices
 */
export function triangulate(faces: number[][]): number[] {
  const indices: number[] = [];
  for (const face of faces) {
    if (face.length < 3) continue;
    const v0 = face[0];
    for (let i = 1; i < face.length - 1; i++) {
      indices.push(v0, face[i], face[i + 1]);
    }
  }
  return indices;
}

/**
 * Trim display name to a maximum of 5 words
 * @param name - The display name to trim
 * @returns Trimmed display name with "..." if truncated
 */
export function trimDisplayName(name: string): string {
  if (!name) return '';
  const words = name.trim().split(/\s+/);
  if (words.length <= 3) return name;
  return words.slice(0, 3).join(' ') + '...';
}

/**
 * Compute a perceptually-distinct HSL color for analysis object group at given index.
 * Uses golden-angle hue distribution — no stored palette, computed at call time.
 */
export function getAnalysisGroupColor(index: number): string {
  return `hsl(${(index * 137.5) % 360}, 68%, 58%)`;
}

/**
 * Viewer color groups for model-analysis object groups (one color per group,
 * groups without objects dropped). `only` restricts the result to one group.
 */
export function buildAnalysisColorGroups(
  objects: ReadonlyArray<{ object_ids?: Record<string, unknown> }>,
  only?: number,
): { objectIds: string[]; color: string }[] {
  return objects
    .map((obj, i) => ({ objectIds: Object.keys(obj.object_ids ?? {}), color: getAnalysisGroupColor(i) }))
    .filter((g, i) => g.objectIds.length > 0 && (only === undefined || i === only));
}

/**
 * Convert a dBFS value to linear gain (0 dBFS → 1.0).
 * formula: 10^(dbfs/20)
 */
export function dbfsToLinear(dbfs: number): number {
  return Math.pow(10, dbfs / 20);
}

/**
 * Convert a linear gain to dBFS (1.0 → 0 dBFS).
 * formula: 20*log10(linear)
 * Returns -Infinity for 0.
 */
export function linearToDbfs(linear: number): number {
  if (linear <= 0) return -Infinity;
  return 20 * Math.log10(linear);
}
