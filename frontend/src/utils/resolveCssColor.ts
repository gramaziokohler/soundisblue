/**
 * Resolves a CSS colour expression (`var(--token)`, `color-mix(...)`) to the concrete colour the browser
 * computes for it, for APIs that take no custom properties (canvas `fillStyle`).
 */

import { getResolvedColorTheme } from '@/utils/color-theme';

const cache = new Map<string, string>();

/**
 * The computed colour of `expression` in the current theme. Cached per theme and expression (a DAW draws
 * hundreds of clips with a handful of colours). Returns the expression itself outside a browser.
 */
export function resolveCssColor(expression: string): string {
  if (typeof document === 'undefined') return expression;
  const key = `${getResolvedColorTheme()}|${expression}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;
  const probe = document.createElement('span');
  probe.style.display = 'none';
  probe.style.color = expression;
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).color || expression;
  probe.remove();
  cache.set(key, resolved);
  return resolved;
}
