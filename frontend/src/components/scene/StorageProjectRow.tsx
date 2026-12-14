'use client';

/** One project of the storage dialog with its versions: what each one frees, its simulations, and why it must stay. */

import { formatRelativeTime } from '@/components/scene/modelBrowserShared';
import { Checkbox } from '@/components/ui/Checkbox';
import { isProjectSelected, isVersionSelected, projectBlock, versionBlock } from '@/lib/project/storage-selection';
import { useModelStore, useStorageStore } from '@/store';
import type { StorageProjectUsage, StorageVersionUsage } from '@/types';
import { formatBytes } from '@/utils/formatBytes';

function simulationLabel(count: number | null): string {
  if (count === null) return 'sims unknown';
  return `${count} sim${count === 1 ? '' : 's'}`;
}

function VersionRow({ project, version }: { project: StorageProjectUsage; version: StorageVersionUsage }) {
  const { project_id } = project;
  const withProject = useStorageStore((s) => isProjectSelected(s.selection, project_id));
  const isSelected = useStorageStore((s) => isVersionSelected(s.selection, project_id, version.version));
  const isDeleting = useStorageStore((s) => s.isDeleting);
  const block = versionBlock(project, version);

  return (
    <li className="storage-row storage-row--version">
      <Checkbox
        checked={isSelected || withProject}
        disabled={block !== null || withProject || isDeleting}
        onChange={() => useStorageStore.getState().toggleVersion(project_id, version.version)}
        label={`v${version.version} of ${project.name}`}
        size={14}
      />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-1.5">
          <span>v{version.version}</span>
          {version.n_simulations !== 0 && (
            <span className="mv-tag mv-tag--neutral">{simulationLabel(version.n_simulations)}</span>
          )}
        </span>
        <span className="mv-hint block truncate">
          {[formatRelativeTime(version.created_at), version.file_name].filter(Boolean).join(' · ')}
        </span>
        {block && <span className="mv-hint block">{block}</span>}
      </span>
      <span className="storage-row__size">
        {block ? formatBytes(version.bytes) : `frees ${formatBytes(version.freeable_bytes)}`}
      </span>
    </li>
  );
}

/**
 * Usage:
 * ```tsx
 * <StorageProjectRow project={project} />
 * ```
 */
export function StorageProjectRow({ project }: { project: StorageProjectUsage }) {
  const { project_id } = project;
  const openProjectId = useModelStore((s) => s.project?.project_id ?? null);
  const upload = useModelStore((s) => s.upload);
  const isSelected = useStorageStore((s) => isProjectSelected(s.selection, project_id));
  const isPartlySelected = useStorageStore((s) => s.selection.versions.some((v) => v.project_id === project_id));
  const isDeleting = useStorageStore((s) => s.isDeleting);
  const block = projectBlock(project, { openProjectId, upload });

  return (
    <li>
      <div className="storage-row">
        <Checkbox
          checked={isSelected}
          indeterminate={isPartlySelected}
          disabled={block !== null || isDeleting}
          onChange={() => useStorageStore.getState().toggleProject(project_id)}
          label={`Whole project ${project.name}`}
        />
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1.5">
            <span className="truncate font-medium">{project.name}</span>
            {project_id === openProjectId && <span className="mv-tag">open</span>}
          </span>
          {block && <span className="mv-hint block">{block}</span>}
        </span>
        <span className="storage-row__size">{block ? '' : 'frees '}{formatBytes(project.model_bytes)}</span>
      </div>
      <ul>
        {project.versions.map((version) => (
          <VersionRow key={version.version} project={project} version={version} />
        ))}
      </ul>
    </li>
  );
}
