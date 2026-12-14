/** Rules of the version list (plan §2.12), the same as the server's: which versions open, and which one goes next. */

import type { ProjectRevisionInfo } from '@/types';
import { MODEL_VERSION } from '@/utils/constants';

/** Versions that still have their geometry, newest first. */
const openable = (versions: readonly ProjectRevisionInfo[]) => versions.filter((v) => !v.geometry_deleted);

/**
 * The version that a new one removes: the oldest, once as many as are kept exist. An upload, a re-import and
 * "Make this the latest" all create one.
 */
function versionRemovedByNext(versions: readonly ProjectRevisionInfo[]): ProjectRevisionInfo | null {
  const kept = openable(versions);
  return kept.length >= MODEL_VERSION.KEEP ? kept[kept.length - 1] : null;
}

/** "v1 will be removed", or null while there is room for another version. */
export function removalNote(versions: readonly ProjectRevisionInfo[]): string | null {
  const removed = versionRemovedByNext(versions);
  return removed && `v${removed.version} will be removed: ${MODEL_VERSION.KEEP} versions are kept`;
}
