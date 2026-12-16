'use client';

/** Dialog to start or open a project: upload a model or project file, a new empty project, or one from the list. */

import { useState, type ChangeEvent, type DragEvent } from 'react';
import { FileUploadArea } from '@/components/controls/FileUploadArea';
import { ProjectBrowser } from '@/components/scene/ProjectBrowser';
import { ProjectImportButton } from '@/components/scene/ProjectImportButton';
import { ProjectNameForm } from '@/components/scene/ProjectNameForm';
import { StorageUsageLine } from '@/components/scene/StorageUsageLine';
import { DashedAddButton } from '@/components/ui/DashedAddButton';
import { ModalShell } from '@/components/ui/ModalShell';
import { PlanLockButton } from '@/components/ui/PlanLock';
import { useCanEdit } from '@/hooks/useCanEdit';
import { usePlan } from '@/hooks/usePlan';
import { useModelStore } from '@/store';
import type { ProjectInfo } from '@/types';
import { LOCAL_PROJECT, MODEL_FILE_EXTENSIONS } from '@/utils/constants';

interface ProjectsModalProps {
  onClose: () => void;
  /** Into the open project if it has no model yet, else into a new one. */
  onUploadModel: (file: File) => void;
  onCreateEmpty: (name: string) => void;
  onImportProject: (file: File) => void;
  /** Save the open project's scene; null when that is not possible. */
  flushSave: () => Promise<number | null>;
  onOpenProject: (project: ProjectInfo) => void;
  onOpenProjectDeleted: () => void;
}

/**
 * Mount while open, so the list is read each time.
 *
 * Usage:
 * ```tsx
 * {show && <ProjectsModal onClose={close} onUploadModel={upload} onCreateEmpty={create} ... />}
 * ```
 */
export function ProjectsModal({
  onClose, onUploadModel, onCreateEmpty, onImportProject, onOpenProject, onOpenProjectDeleted, flushSave,
}: ProjectsModalProps) {
  const canEdit = useCanEdit();
  const { canImport } = usePlan();
  const project = useModelStore((s) => s.project);
  // A project with a model gets new versions from its own menu; here they would look like a new project.
  const canUpload = useModelStore((s) => s.headRevision === null);
  const [isDragging, setIsDragging] = useState(false);
  const [isNaming, setIsNaming] = useState(false);

  /** Hand over to the page, which shows the progress itself. */
  const leaveWith = (action: () => void) => {
    onClose();
    action();
  };
  const upload = (files: FileList | null) => {
    const file = files?.[0];
    if (file) leaveWith(() => onUploadModel(file));
  };
  const onDrag = (dragging: boolean) => (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(dragging);
  };

  return (
    <ModalShell title={project && canUpload ? `Add a model to “${project.name}”` : 'Projects'} onClose={onClose}>
      <div className="flex flex-col gap-3">
        {canUpload && !canImport && <PlanLockButton label="Upload a 3D model" feature="import" />}
        {canUpload && canImport && (
          <FileUploadArea
            file={null}
            isDragging={isDragging}
            acceptedFormats={MODEL_FILE_EXTENSIONS.join(',')}
            acceptedExtensions={MODEL_FILE_EXTENSIONS.join(', ')}
            onFileChange={(e: ChangeEvent<HTMLInputElement>) => upload(e.target.files)}
            onDragOver={onDrag(true)}
            onDragLeave={onDrag(false)}
            onDrop={(e) => {
              onDrag(false)(e);
              upload(e.dataTransfer.files);
            }}
            inputId="project-model-upload"
            fluid
          />
        )}
        {isNaming ? (
          <ProjectNameForm
            initialName={LOCAL_PROJECT.DEFAULT_NAME}
            confirmLabel="Create"
            onSubmit={(name) => leaveWith(() => onCreateEmpty(name))}
            onCancel={() => setIsNaming(false)}
          />
        ) : (
          <DashedAddButton label="New empty project" title="Create a project without a model" onClick={() => setIsNaming(true)} />
        )}
        {canEdit && canImport && <ProjectImportButton onImport={(file) => leaveWith(() => onImportProject(file))} />}
        {canEdit && !canImport && <PlanLockButton label="Import project file" feature="import" />}
        <ProjectBrowser
          flushSave={flushSave}
          onOpen={(chosen) => leaveWith(() => onOpenProject(chosen))}
          onOpenProjectDeleted={onOpenProjectDeleted}
        />
        <StorageUsageLine />
      </div>
    </ModalShell>
  );
}
