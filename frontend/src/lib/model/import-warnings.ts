/** What an import skipped or changed, grouped for reading: thousands of objects can share one problem. */

import type { ModelImportCommitted, ModelManifest, ModelWarning } from '@/types';
import { MODEL_IMPORT_WARNINGS } from '@/utils/constants';

/** One problem, with what the user can do about it. */
export interface WarningSummary {
  code: string;
  sourceType: string | null;
  count: number;
  title: string;
  remedy: string | null;
}

/** The affected objects of one type on one layer. */
export interface WarningObjects {
  key: string;
  /** Full path of the layer. */
  layer: string;
  sourceType: string | null;
  objects: { name: string; problem: string }[];
}

const titleOf = (code: string) => MODEL_IMPORT_WARNINGS[code]?.title ?? code.replaceAll('_', ' ');
const keyOf = (...parts: (string | null)[]) => JSON.stringify(parts);

function groupBy<T>(items: readonly T[], key: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const group = groups.get(key(item));
    if (group) group.push(item);
    else groups.set(key(item), [item]);
  }
  return groups;
}

/**
 * One line per problem and object type, the most frequent first. The texts are those the import sent (`result`) when
 * it was this revision's, else the app's own.
 */
export function summarizeWarnings(
  warnings: readonly ModelWarning[],
  result: ModelImportCommitted['warnings'] = [],
): WarningSummary[] {
  const sent = new Map(result.map((group) => [group.code, group.remedy]));
  return [...groupBy(warnings, (w) => keyOf(w.code, w.source_type)).values()]
    .map(([first, ...rest]) => ({
      code: first.code,
      sourceType: first.source_type,
      count: rest.length + 1,
      title: titleOf(first.code),
      remedy: sent.get(first.code) ?? MODEL_IMPORT_WARNINGS[first.code]?.remedy ?? null,
    }))
    .sort((a, b) => b.count - a.count);
}

/** The affected objects by layer, then type. A layer that is not in the model keeps the name the import gave it. */
export function groupWarningObjects(
  warnings: readonly ModelWarning[],
  layers: ModelManifest['layers'],
): WarningObjects[] {
  const paths = new Map(layers.map((layer) => [layer.id, layer.path]));
  return [...groupBy(warnings, (w) => keyOf(w.layer, w.source_type))]
    .map(([key, group]) => ({
      key,
      layer: (group[0].layer && (paths.get(group[0].layer) ?? group[0].layer)) || 'No layer',
      sourceType: group[0].source_type,
      objects: group.map((w) => ({ name: w.name || 'Unnamed object', problem: titleOf(w.code) })),
    }))
    .sort((a, b) => a.layer.localeCompare(b.layer) || (a.sourceType ?? '').localeCompare(b.sourceType ?? ''));
}
