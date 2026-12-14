'use client';

/** List of the user's projects, newest first: open, rename, export or delete one. */

import { useCallback, useEffect, useState } from 'react';
import {
  ExportIcon, ModelCardMenu, ModelCardMenuItem, ModelCardMenuTrigger, RenameIcon, TrashIcon,
} from '@/components/scene/ModelCardMenu';
import { MODEL_BROWSER_STYLES, MODEL_CARD_CLASS, formatRelativeTime } from '@/components/scene/modelBrowserShared';
import { ProjectExportNotice } from '@/components/scene/ProjectExportNotice';
import { ProjectNameForm } from '@/components/scene/ProjectNameForm';
import { Badge } from '@/components/ui/Badge';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { EmptyState } from '@/components/ui/EmptyState';
import { Notice } from '@/components/ui/Notice';
import { Spinner } from '@/components/ui/Spinner';
import { useCanEdit } from '@/hooks/useCanEdit';
import { apiService } from '@/services/api';
import { useModelStore, useProjectExportStore, useStorageStore } from '@/store';
import type { ProjectInfo } from '@/types';
import { LOCAL_PROJECT } from '@/utils/constants';
import { formatBytes } from '@/utils/formatBytes';
import { getScale } from '@/utils/scale';

const LIST_VIEWPORT_FRACTION = 0.4;

interface ProjectBrowserProps {
  onOpen: (project: ProjectInfo) => void;
  /** The project that is open in this page was deleted. */
  onOpenProjectDeleted: () => void;
  /** Save the open project's scene; null when that is not possible. */
  flushSave: () => Promise<number | null>;
}

function describe(project: ProjectInfo): string {
  const model = project.model_revision === null ? 'No model' : `Model ${formatBytes(project.model_bytes)}`;
  return `${model} · changed ${formatRelativeTime(project.updated_at)}`;
}

/** What the card shows below its row. */
type CardAction = 'rename' | 'delete' | null;

function ProjectCard({ project, isOpen, flushSave, onOpen, onChanged, onDeleted }: {
  project: ProjectInfo;
  isOpen: boolean;
  flushSave: () => Promise<number | null>;
  onOpen: () => void;
  onChanged: (project: ProjectInfo) => void;
  onDeleted: () => void;
}) {
  const canEdit = useCanEdit();
  const [menuOpen, setMenuOpen] = useState(false);
  const [action, setAction] = useState<CardAction>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isExporting = useProjectExportStore((s) => s.exports[project.project_id]?.phase === 'running');

  const exportFile = () => {
    setMenuOpen(false);
    // Only the open project can hold changes that are not saved yet.
    void useProjectExportStore.getState().exportProject(project.project_id, isOpen ? flushSave : undefined);
  };

  const start = (next: CardAction) => {
    setMenuOpen(false);
    setError(null);
    setAction(next);
  };

  const run = async (work: () => Promise<void>, failure: string) => {
    setBusy(true);
    setError(null);
    try {
      await work();
      setAction(null);
    } catch (err) {
      setError(`${failure}: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setBusy(false);
    }
  };

  const rename = (name: string) =>
    run(async () => onChanged(await apiService.updateProject(project.project_id, { name })), LOCAL_PROJECT.RENAME_FAILED);

  const remove = () =>
    run(async () => {
      await apiService.deleteProject(project.project_id);
      onDeleted();
    }, LOCAL_PROJECT.DELETE_FAILED);

  return (
    <div className="flex flex-col gap-1.5">
      <div className="relative">
        <button
          type="button"
          onClick={onOpen}
          disabled={busy || isOpen}
          className={MODEL_CARD_CLASS}
          style={{
            padding: MODEL_BROWSER_STYLES.CARD_PADDING,
            paddingRight: MODEL_BROWSER_STYLES.CARD_PADDING_RIGHT,
            borderRadius: MODEL_BROWSER_STYLES.CARD_BORDER_RADIUS,
          }}
        >
          <span className="flex-1 min-w-0">
            <span className="flex items-center gap-2">
              <span className="text-xs font-medium truncate text-foreground">{project.name}</span>
              {isOpen && <Badge variant="primary">Open</Badge>}
            </span>
            <span className="block text-xs mt-0.5 truncate text-secondary-hover">{describe(project)}</span>
          </span>
        </button>
        {canEdit && <ModelCardMenuTrigger open={menuOpen} onToggle={() => setMenuOpen((open) => !open)} />}
        {menuOpen && (
          <ModelCardMenu onClose={() => setMenuOpen(false)}>
            <ModelCardMenuItem icon={<RenameIcon />} label="Rename" onClick={() => start('rename')} />
            {!isExporting && (
              <ModelCardMenuItem icon={<ExportIcon />} label="Export project file" onClick={exportFile} />
            )}
            <ModelCardMenuItem icon={<TrashIcon />} label="Delete project" danger onClick={() => start('delete')} />
          </ModelCardMenu>
        )}
      </div>
      <ProjectExportNotice projectId={project.project_id} />
      {action === 'rename' && (
        <ProjectNameForm
          initialName={project.name}
          confirmLabel="Rename"
          busy={busy}
          onSubmit={(name) => void rename(name)}
          onCancel={() => start(null)}
        />
      )}
      {action === 'delete' && (
        <ConfirmDialog
          message={`Delete “${project.name}”? ${LOCAL_PROJECT.DELETE_WARNING}`}
          confirmLabel={busy ? 'Deleting' : 'Delete'}
          variant="danger"
          disabled={busy}
          onConfirm={() => void remove()}
          onCancel={() => start(null)}
        />
      )}
      {error && <Notice type="error" message={error} />}
    </div>
  );
}

/**
 * Usage:
 * ```tsx
 * <ProjectBrowser onOpen={openProject} onOpenProjectDeleted={goHome} flushSave={flushForSending} />
 * ```
 */
export function ProjectBrowser({ onOpen, onOpenProjectDeleted, flushSave }: ProjectBrowserProps) {
  const [projects, setProjects] = useState<ProjectInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const openId = useModelStore((s) => s.project?.project_id ?? null);

  const load = useCallback(() => {
    setError(null);
    apiService.listProjects().then(setProjects, (err: unknown) => {
      setError(err instanceof Error ? err.message : String(err));
    });
  }, []);
  useEffect(load, [load]);

  const handleChanged = (changed: ProjectInfo) => {
    setProjects((list) => list && list.map((p) => (p.project_id === changed.project_id ? changed : p)));
    if (changed.project_id === openId) useModelStore.getState().openProject(changed);
  };

  const handleDeleted = (projectId: string) => {
    setProjects((list) => list && list.filter((p) => p.project_id !== projectId));
    useStorageStore.getState().refresh();
    if (projectId === openId) onOpenProjectDeleted();
  };

  if (error) {
    return (
      <div className="flex flex-col gap-2">
        <Notice type="error" message={error} />
        <button
          type="button"
          onClick={load}
          className="self-start text-xs px-3 py-1 rounded text-secondary-hover border border-secondary-light"
        >
          Retry
        </button>
      </div>
    );
  }
  if (!projects) {
    return (
      <div className="flex justify-center py-3">
        <Spinner size={18} />
      </div>
    );
  }
  if (projects.length === 0) return <EmptyState message="No projects yet." />;
  return (
    <div
      className="flex flex-col overflow-y-auto"
      style={{
        gap: MODEL_BROWSER_STYLES.CARD_GAP,
        maxHeight: Math.min(MODEL_BROWSER_STYLES.MAX_HEIGHT, getScale().viewport.height * LIST_VIEWPORT_FRACTION),
      }}
    >
      {projects.map((project) => (
        <ProjectCard
          key={project.project_id}
          project={project}
          isOpen={project.project_id === openId}
          flushSave={flushSave}
          onOpen={() => onOpen(project)}
          onChanged={handleChanged}
          onDeleted={() => handleDeleted(project.project_id)}
        />
      ))}
    </div>
  );
}
