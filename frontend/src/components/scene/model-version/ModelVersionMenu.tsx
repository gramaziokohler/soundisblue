'use client';

/** Upward popover of the model pill: the versions of the model, a new upload, its import options and warnings, and other projects. */

import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { selectIsUploading, useAcousticsSimulationStore, useModelStore } from '@/store';
import { HoverTip } from '@/components/ui/HoverTip';
import { Spinner } from '@/components/ui/Spinner';
import { planLockText } from '@/components/ui/PlanLock';
import { useCanEdit } from '@/hooks/useCanEdit';
import { usePlan } from '@/hooks/usePlan';
import { useSoundScenes } from '@/hooks/useSoundScenes';
import { removalNote } from '@/lib/model/model-versions';
import { MODEL_FILE_EXTENSIONS, MODEL_VERSION, SCENE_TRANSFER } from '@/utils/constants';
import { VersionRow } from './VersionRow';

export interface ModelVersionMenuProps {
  kind: 'model' | 'project';
  /** Distance from the viewport's right edge (aligns the menu with the pill). */
  anchorRight: number;
  name: string;
  /** Element whose clicks must not count as "outside" (the pill toggles itself). */
  ignoreRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  onOpenModelBrowser: () => void;
  onUploadNewVersion: (file: File) => void;
  /** Open the "Send scenes to another model" dialog. */
  onSendScenes: () => void;
}

const ROW_ICON = 14;

const ICONS = {
  upload: 'M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12',
  send: 'M22 2 11 13M22 2l-7 20-4-9-9-4 20-7z',
  projects: 'M16 3h5v5M4 20 21 3M21 16v5h-5M15 15l6 6M4 4l5 5',
  options: 'M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6',
  lock: 'M5 11h14v10H5zM7 11V7a5 5 0 0 1 10 0v4',
  warnings: 'M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0zM12 9v4M12 17h.01',
} as const;

interface MenuRowProps {
  icon: string;
  label: string;
  hint: ReactNode;
  disabled?: boolean;
  /** A free account's row: it stays focusable and says why it does nothing. */
  locked?: boolean;
  onClick: () => void;
}

function MenuRow({ icon, label, hint, disabled, locked = false, onClick }: MenuRowProps) {
  return (
    <button
      type="button"
      role="menuitem"
      className={locked ? 'mv-row mv-muted' : 'mv-row'}
      disabled={disabled}
      aria-disabled={locked || undefined}
      onClick={locked ? undefined : onClick}
    >
      <svg width={ROW_ICON} height={ROW_ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={{ flexShrink: 0 }}>
        <path d={icon} />
      </svg>
      <span className="min-w-0 flex-1">
        <span className="block">{label}</span>
        <span className="mv-hint block">{hint}</span>
      </span>
    </button>
  );
}

/** The versions of the open model, newest first. */
function VersionList({ onClose }: { onClose: () => void }) {
  const [showAll, setShowAll] = useState(false);
  const versions = useModelStore((s) => s.versions);
  const status = useModelStore((s) => s.versionsStatus);
  const loadedRevision = useModelStore((s) => s.loadedRevision);
  const headRevision = useModelStore((s) => s.headRevision);
  const simulations = useAcousticsSimulationStore((s) => s.simulationConfigs);
  const canEdit = useCanEdit();
  const { canImport } = usePlan();
  const { fetchVersions, viewRevision } = useModelStore.getState();

  const visible = showAll ? versions : versions.slice(0, MODEL_VERSION.MENU_VISIBLE_VERSIONS);
  const hiddenCount = versions.length - visible.length;
  const simulationsOn = (revision: number) =>
    simulations.filter((c) => c.state === 'completed' && c.simulatedRevision === revision).length;

  return (
    <div className="mv-popover__section">
      <p className="mv-hint mv-popover__title">Versions</p>
      {status === 'loading' && versions.length === 0 && (
        <div className="mv-row mv-muted">
          <Spinner size={12} /> Loading versions…
        </div>
      )}
      {status === 'error' && versions.length === 0 && (
        <button type="button" className="mv-row mv-muted" onClick={() => void fetchVersions()}>
          Couldn&apos;t load versions. Retry
        </button>
      )}
      <div className={showAll ? 'mv-version-list' : undefined}>
        {visible.map((version) => (
          <VersionRow
            key={version.version}
            version={version}
            isLatest={version.revision === headRevision}
            isCurrent={version.revision === loadedRevision}
            simulationCount={simulationsOn(version.revision)}
            canEdit={canEdit}
            canRestore={canImport}
            onOpen={() => {
              viewRevision(version.revision);
              onClose();
            }}
          />
        ))}
      </div>
      {hiddenCount > 0 && (
        <button type="button" className="mv-row mv-hint" onClick={() => setShowAll(true)}>
          <span style={{ width: ROW_ICON }} aria-hidden="true">▾</span>
          Show {hiddenCount} older version{hiddenCount === 1 ? '' : 's'}
        </button>
      )}
    </div>
  );
}

/**
 * ModelVersionMenu
 *
 * Choosing a version shows it in place: the camera stays, and a refresh returns to the latest. For a project without
 * a model the menu offers to attach one. Closes on an outside click or Escape.
 *
 * Usage:
 * ```tsx
 * <ModelVersionMenu kind="model" anchorRight={12} name={project.name} ignoreRef={pillRef} onClose={close} ... />
 * ```
 */
export function ModelVersionMenu({
  kind,
  anchorRight,
  name,
  ignoreRef,
  onClose,
  onOpenModelBrowser,
  onUploadNewVersion,
  onSendScenes,
}: ModelVersionMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const fileName = useModelStore((s) => s.manifest?.source.file_name ?? null);
  const warningCount = useModelStore((s) => s.warnings.length);
  const isUploading = useModelStore(selectIsUploading);
  const removed = useModelStore((s) => removalNote(s.versions));
  const canEdit = useCanEdit();
  const { canImport } = usePlan();
  const sceneCount = useSoundScenes().length;

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (menuRef.current?.contains(target) || ignoreRef.current?.contains(target)) return;
      onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose, ignoreRef]);

  useEffect(() => {
    const { versionsStatus, fetchVersions } = useModelStore.getState();
    if (versionsStatus === 'idle' || versionsStatus === 'error') void fetchVersions();
  }, []);

  /** Run an action that leaves the menu. */
  const leaveWith = (action: () => void) => () => {
    action();
    onClose();
  };
  const { setModelDialog } = useModelStore.getState();

  return (
    <div
      ref={menuRef}
      className="bar-popover mv-popover"
      role="menu"
      aria-label="Model menu"
      style={{ right: anchorRight, width: MODEL_VERSION.MENU_WIDTH_PX }}
    >
      <div className="mv-popover__section">
        <HoverTip label={name} onlyWhenTruncated>
          <p className="font-medium truncate">{name}</p>
        </HoverTip>
        <p className="mv-hint truncate">{kind === 'model' ? fileName : 'Project without a model'}</p>
      </div>

      {kind === 'model' && <VersionList onClose={onClose} />}

      <div className="mv-popover__section">
        {kind === 'model' && warningCount > 0 && (
          <MenuRow
            icon={ICONS.warnings}
            label={`Import warnings (${warningCount.toLocaleString('en')})…`}
            hint="Objects that were skipped or changed, and what to do"
            onClick={leaveWith(() => setModelDialog('warnings'))}
          />
        )}
        {kind === 'model' && canEdit && !canImport && (
          <MenuRow icon={ICONS.lock} label="Upload new version…" hint={planLockText('versions')} locked onClick={() => undefined} />
        )}
        {kind === 'model' && canEdit && canImport && (
          <>
            <input
              ref={fileInputRef}
              type="file"
              accept={MODEL_FILE_EXTENSIONS.join(',')}
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (file) leaveWith(() => onUploadNewVersion(file))();
              }}
            />
            <MenuRow
              icon={ICONS.upload}
              label={isUploading ? 'Uploading new version…' : 'Upload new version…'}
              hint={removed ?? MODEL_FILE_EXTENSIONS.join(', ')}
              disabled={isUploading}
              onClick={() => fileInputRef.current?.click()}
            />
            <MenuRow
              icon={ICONS.options}
              label="Import options…"
              hint="Units and up axis of the file"
              disabled={isUploading}
              onClick={leaveWith(() => setModelDialog('importOptions'))}
            />
          </>
        )}
        {kind === 'project' && canEdit && (
          <MenuRow
            icon={canImport ? ICONS.upload : ICONS.lock}
            label="Attach a model…"
            hint={canImport ? 'Upload a file' : planLockText('import')}
            locked={!canImport}
            onClick={leaveWith(onOpenModelBrowser)}
          />
        )}
        <MenuRow
          icon={ICONS.send}
          label={SCENE_TRANSFER.MENU_LABEL}
          hint={sceneCount === 0 ? 'No sound scenes in this project yet' : SCENE_TRANSFER.MENU_HINT}
          disabled={sceneCount === 0}
          onClick={leaveWith(onSendScenes)}
        />
        {kind === 'model' && (
          <MenuRow
            icon={ICONS.projects}
            label="Open another project…"
            hint="Browse your projects"
            onClick={leaveWith(onOpenModelBrowser)}
          />
        )}
      </div>
    </div>
  );
}
