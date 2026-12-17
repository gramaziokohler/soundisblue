/** The doc entries (one per simulation type) and the lookups the doc pages and the in-app help cards share. */

import type { DocEntry, DocParam } from '@/types/docs';
import type { HoverHelp } from '@/types/help';
import { hybrid } from './hybrid';
import { importIrs } from './import-irs';
import { rayTracing } from './ray-tracing';
import { shoebox } from './shoebox';
import { wave } from './wave';
import { ROUTES } from '@/utils/routes';

/** In the order the types are offered when you add a simulation. */
export const DOC_ENTRIES: readonly DocEntry[] = [shoebox, rayTracing, wave, hybrid, importIrs];

const DOCS_ROOT = ROUTES.DOCS;

/** Id of one parameter: `simulation.ray-tracing.n_rays`. */
export const docParamId = (entry: DocEntry, key: string): string => `${entry.id}.${key}`;

/** The page of an entry, or of one of its parameters when a key is given (its anchor). */
export const docHref = (entry: DocEntry, key?: string): string =>
  key === undefined ? `${DOCS_ROOT}/${entry.slug}` : `${DOCS_ROOT}/${entry.slug}#${key}`;

export function findDocBySlug(slug: string): DocEntry | undefined {
  return DOC_ENTRIES.find((entry) => entry.slug === slug);
}

interface DocTarget {
  entry: DocEntry;
  param?: DocParam;
}

const TARGETS = new Map<string, DocTarget>(
  DOC_ENTRIES.flatMap((entry): Array<[string, DocTarget]> => [
    [entry.id, { entry }],
    ...entry.params.map((param): [string, DocTarget] => [docParamId(entry, param.key), { entry, param }]),
  ]),
);

/**
 * The help card of a simulation type or of one of its parameters (hover family, third level), from the
 * same entry as its doc page. `link: false` drops "Read more" (the public share view has no docs).
 */
export function docHelp(id: string, opts: { link?: boolean } = {}): HoverHelp | undefined {
  const target = TARGETS.get(id);
  if (!target) return undefined;
  const { entry, param } = target;
  const source = param ?? entry;
  return {
    title: param ? param.label : entry.title,
    summary: source.summary,
    loopSrc: source.loop,
    posterSrc: source.poster,
    href: opts.link === false ? undefined : docHref(entry, param?.key),
  };
}
