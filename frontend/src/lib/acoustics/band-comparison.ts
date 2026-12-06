/**
 * Comparing simulation cards in the band chart: which cards can be compared, the toggle rules of the
 * per-card selection, and the alignment of several cards' band metrics onto one list of bands.
 */

import type { BandMetricKey, BandMetrics } from '@/lib/acoustics/band-metrics';
import type { SimulationConfig } from '@/types/acoustics';
import { CARD_TYPE_LABELS } from '@/types/card';

/** One series of the band chart. */
export interface BandChartSeries {
  name: string;
  /** One value per band; null where the band was not measured. */
  values: Array<number | null>;
  /** Id of the compared card the series stands for (absent on the card in focus): lets the legend remove it. */
  id?: string;
}

/** A card's band metrics, as the chart compares them. */
export interface BandComparisonEntry {
  name: string;
  id?: string;
  /** Null for a card without band metrics: its series is all gaps. */
  metrics: BandMetrics | null;
}

export interface AlignedBandSeries {
  /** Every band any of the cards measured, ascending (Hz). */
  frequencies: number[];
  series: BandChartSeries[];
  /** Per band: whether any card's T30 decay is too short to trust there. */
  unreliableT30: boolean[];
}

/** A card holds results to compare once it is completed (a ShoeBox room has none). */
export function isComparableConfig(config: SimulationConfig): boolean {
  return config.state === 'completed' && config.type !== 'resonance';
}

/** Name of a card: its own, else its type label. */
export function comparisonCardName(config: SimulationConfig): string {
  return config.display_name || CARD_TYPE_LABELS[config.type] || 'Simulation';
}

/**
 * The compared ids after toggling `otherId`: removed when present, appended when absent and there is
 * room (`max`), else unchanged.
 */
export function toggleComparisonId(ids: readonly string[], otherId: string, max: number): string[] {
  if (ids.includes(otherId)) return ids.filter((id) => id !== otherId);
  return ids.length >= max ? [...ids] : [...ids, otherId];
}

/**
 * The comparison map without the cards that can no longer be compared (removed, running again, no
 * results), as a key or as a compared card; empty selections are dropped. Returns `map` itself when
 * nothing changes.
 */
export function pruneComparisons(
  map: Readonly<Record<string, string[]>>,
  configs: readonly SimulationConfig[],
): Record<string, string[]> {
  const valid = new Set(configs.filter(isComparableConfig).map((c) => c.id));
  let changed = false;
  const out: Record<string, string[]> = {};
  for (const [id, others] of Object.entries(map)) {
    if (!valid.has(id)) { changed = true; continue; }
    const kept = others.filter((other) => valid.has(other));
    if (kept.length !== others.length) changed = true;
    if (kept.length === 0) { changed = true; continue; }
    out[id] = kept;
  }
  return changed ? out : (map as Record<string, string[]>);
}

/**
 * One series per entry for `key`, over the union of the entries' bands matched by frequency; a band an
 * entry did not measure is a gap (null), never a zero. Names and ids are kept in entry order.
 */
export function alignBandSeries(entries: readonly BandComparisonEntry[], key: BandMetricKey): AlignedBandSeries {
  const frequencies = [...new Set(entries.flatMap((e) => e.metrics?.frequencies ?? []))].sort((a, b) => a - b);
  const series = entries.map((entry): BandChartSeries => ({
    name: entry.name,
    ...(entry.id !== undefined ? { id: entry.id } : {}),
    values: frequencies.map((hz) => {
      const band = entry.metrics?.frequencies.indexOf(hz) ?? -1;
      return band < 0 ? null : entry.metrics?.values[key][band] ?? null;
    }),
  }));
  const unreliableT30 = frequencies.map((hz) => entries.some((entry) => {
    const band = entry.metrics?.frequencies.indexOf(hz) ?? -1;
    return band >= 0 && entry.metrics?.unreliableT30[band] === true;
  }));
  return { frequencies, series, unreliableT30 };
}
