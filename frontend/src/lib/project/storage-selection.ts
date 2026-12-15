/**
 * What can be deleted in the storage dialog, and whether it makes room for a waiting upload (plan §2.13). Pure logic.
 *
 * Versions of a project share unchanged meshes, so the sizes in the list never add up: the bytes a selection frees
 * come from the server (`dry_run`, `store/storageStore.ts`).
 */

import { isWaitingForSpace } from '@/lib/model/upload-resume';
import type { ModelUpload } from '@/store/modelUploadSlice';
import type { StorageFreeRequest, StorageProjectUsage, StorageUsageResponse, StorageVersionUsage } from '@/types';
import { MODEL_STORAGE, MODEL_VERSION } from '@/utils/constants';

/** Whole projects, and single versions of other projects. */
export type StorageSelection = Omit<StorageFreeRequest, 'dry_run'>;

export const EMPTY_SELECTION: StorageSelection = { versions: [], project_ids: [] };

/** What the page is doing with projects: decides what must stay. */
interface StorageContext {
  openProjectId: string | null;
  upload: ModelUpload | null;
}

export const isEmptySelection = (selection: StorageSelection): boolean =>
  selection.versions.length === 0 && selection.project_ids.length === 0;

export const isProjectSelected = (selection: StorageSelection, projectId: string): boolean =>
  selection.project_ids.includes(projectId);

export const isVersionSelected = (selection: StorageSelection, projectId: string, version: number): boolean =>
  selection.versions.some((v) => v.project_id === projectId && v.version === version);

/** Projects that use storage, the largest first, each with its versions by the space they free. */
export function sortedProjects(usage: StorageUsageResponse): StorageProjectUsage[] {
  return usage.projects
    .filter((project) => project.model_bytes > 0)
    .sort((a, b) => b.model_bytes - a.model_bytes)
    .map((project) => ({
      ...project,
      versions: [...project.versions].sort((a, b) => b.freeable_bytes - a.freeable_bytes || b.version - a.version),
    }));
}

const latestVersion = (project: StorageProjectUsage): number => Math.max(...project.versions.map((v) => v.version));

/** Why this version cannot be deleted on its own; null when it can. */
export function versionBlock(project: StorageProjectUsage, version: StorageVersionUsage): string | null {
  if (version.in_use) return 'In use by a running simulation';
  if (version.version === latestVersion(project)) return 'Latest version: goes only with its project';
  return null;
}

/** Why this project cannot be deleted; null when it can. */
export function projectBlock(project: StorageProjectUsage, { openProjectId, upload }: StorageContext): string | null {
  const used = project.versions.find((v) => v.in_use);
  if (used) return `A running simulation uses v${used.version}`;
  if (!upload || upload.phase === 'committed') return null;
  if (upload.projectId === project.project_id) return 'The upload goes into this project';
  // Deleting it leaves the page, and the upload with it.
  return openProjectId === project.project_id ? 'This project is open, and an upload waits here' : null;
}

/** A project takes the place of its selected versions. */
export function toggleProject(selection: StorageSelection, projectId: string): StorageSelection {
  if (isProjectSelected(selection, projectId)) {
    return { ...selection, project_ids: selection.project_ids.filter((id) => id !== projectId) };
  }
  return {
    versions: selection.versions.filter((v) => v.project_id !== projectId),
    project_ids: [...selection.project_ids, projectId],
  };
}

export function toggleVersion(selection: StorageSelection, projectId: string, version: number): StorageSelection {
  const versions = isVersionSelected(selection, projectId, version)
    ? selection.versions.filter((v) => v.project_id !== projectId || v.version !== version)
    : [...selection.versions, { project_id: projectId, version }];
  return { ...selection, versions };
}

/** Without what is gone or cannot be deleted any more; the same object when nothing changes. */
export function pruneSelection(
  selection: StorageSelection,
  usage: StorageUsageResponse,
  context: StorageContext,
): StorageSelection {
  const byId = new Map(usage.projects.map((project) => [project.project_id, project]));
  const project_ids = selection.project_ids.filter((id) => {
    const project = byId.get(id);
    return project !== undefined && projectBlock(project, context) === null;
  });
  const versions = selection.versions.filter(({ project_id, version }) => {
    const project = byId.get(project_id);
    const entry = project?.versions.find((v) => v.version === version);
    return project !== undefined && entry !== undefined && versionBlock(project, entry) === null;
  });
  const isSame = project_ids.length === selection.project_ids.length && versions.length === selection.versions.length;
  return isSame ? selection : { versions, project_ids };
}

/** The upload that waits for space, or null. */
export const waitingUpload = (upload: ModelUpload | null): ModelUpload | null =>
  isWaitingForSpace(upload) ? upload : null;

/**
 * Bytes still to be freed before the waiting upload can go on; 0 when it can go on now.
 *
 * Refused before it began (507), nobody knows yet what the model needs: one free byte lets it start.
 * `freedBytes` is the server's figure for `selection`. When the project of the upload has all the versions that are
 * kept, the import removes the oldest one, and the needed bytes count on that. Deleting a version of that project
 * makes the removal unnecessary, so the oldest one's share would count twice.
 */
export function bytesStillNeeded(
  upload: ModelUpload,
  usage: StorageUsageResponse,
  selection: StorageSelection,
  freedBytes: number,
): number {
  const needed = upload.needsSpace?.needed_bytes ?? 1;
  let countedTwice = 0;
  if (upload.needsSpace && selection.versions.some((v) => v.project_id === upload.projectId)) {
    const versions = usage.projects.find((p) => p.project_id === upload.projectId)?.versions ?? [];
    const oldest = [...versions].sort((a, b) => a.version - b.version)[0];
    if (versions.length >= MODEL_VERSION.KEEP && !oldest.in_use) countedTwice = oldest.freeable_bytes;
  }
  return Math.max(0, usage.used_bytes + needed + countedTwice - usage.limit_bytes - freedBytes);
}

export function usageLevel({ used_bytes, limit_bytes }: StorageUsageResponse): 'normal' | 'warning' | 'full' {
  if (used_bytes >= limit_bytes) return 'full';
  return used_bytes >= limit_bytes * MODEL_STORAGE.WARNING_FRACTION ? 'warning' : 'normal';
}

const joined = (parts: string[]): string =>
  parts.length < 2 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;

/** The selection by name: "v1 and v2 of “Hall”; the whole project “Old”". */
export function describeSelection(selection: StorageSelection, usage: StorageUsageResponse): string {
  return usage.projects
    .flatMap(({ project_id, name }) => {
      if (isProjectSelected(selection, project_id)) return [`the whole project “${name}”`];
      const versions = selection.versions.filter((v) => v.project_id === project_id).map((v) => v.version);
      return versions.length > 0 ? [`${joined(versions.sort((a, b) => a - b).map((v) => `v${v}`))} of “${name}”`] : [];
    })
    .join('; ');
}
