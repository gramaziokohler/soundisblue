'use client';

/** One version in the model menu: opens it, makes it the latest, or deletes it after a confirmation. */

import { useState } from 'react';
import { ArrowUpToLine, Check, Lock, Trash2 } from 'lucide-react';
import { formatRelativeTime } from '@/components/scene/modelBrowserShared';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { planLockText } from '@/components/ui/PlanLock';
import { IconButton } from '@/components/ui/IconButton';
import { removalNote } from '@/lib/model/model-versions';
import { useModelStore } from '@/store';
import type { ProjectRevisionInfo } from '@/types';

const ROW_ICON = 14;

/** "14m ago · hall.3dm" */
function subtitle(version: ProjectRevisionInfo): string {
  const file = version.file_name && (version.source_kind === 'restore' ? `restored, ${version.file_name}` : version.file_name);
  return [formatRelativeTime(version.created_at), file, version.geometry_deleted && 'geometry deleted']
    .filter(Boolean)
    .join(' · ');
}

interface VersionRowProps {
  version: ProjectRevisionInfo;
  isLatest: boolean;
  /** It is the one on screen. */
  isCurrent: boolean;
  simulationCount: number;
  /** Restoring and deleting are offered for older versions only. */
  canEdit: boolean;
  /** False for a free account: restoring a version imports it again (shown locked). */
  canRestore?: boolean;
  onOpen: () => void;
}

/**
 * A version whose geometry was deleted stays listed, because simulations ran on it, but does not open.
 *
 * Usage:
 * ```tsx
 * <VersionRow version={v} isLatest={i === 0} isCurrent={v.revision === loaded} simulationCount={2} canEdit onOpen={open} />
 * ```
 */
export function VersionRow({
  version, isLatest, isCurrent, simulationCount, canEdit, canRestore = true, onOpen,
}: VersionRowProps) {
  const [isConfirming, setIsConfirming] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const removed = useModelStore((s) => removalNote(s.versions));
  const label = `v${version.version}`;
  const details = subtitle(version);
  const canChange = canEdit && !isLatest && !version.geometry_deleted;

  const run = async (work: () => Promise<unknown>) => {
    setIsBusy(true);
    setError(null);
    try {
      await work();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'The server refused this.');
    } finally {
      setIsBusy(false);
      setIsConfirming(false);
    }
  };
  const { restoreVersion, deleteVersion } = useModelStore.getState();

  return (
    <div role="none">
      <div role="none" className="mv-version" data-current={isCurrent}>
        <button
          type="button"
          role="menuitemradio"
          aria-checked={isCurrent}
          className="mv-row min-w-0 flex-1"
          disabled={version.geometry_deleted || isBusy}
          onClick={onOpen}
        >
          <span className="mv-version__check" aria-hidden="true">{isCurrent && <Check size={ROW_ICON} strokeWidth={2.5} />}</span>
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-1.5">
              <span className={isCurrent ? 'font-medium' : undefined}>{label}</span>
              {isLatest && <span className="mv-tag">latest</span>}
              {simulationCount > 0 && (
                <span className="mv-tag mv-tag--neutral">{simulationCount} sim{simulationCount === 1 ? '' : 's'}</span>
              )}
            </span>
            <span className="mv-hint block truncate">{details}</span>
          </span>
        </button>
        {canChange && (
          <>
            {canRestore ? (
              <IconButton
                icon={<ArrowUpToLine />}
                label={`Make ${label} the latest${removed ? `. ${removed}` : ''}`}
                disabled={isBusy}
                onClick={() => void run(() => restoreVersion(version.version))}
              />
            ) : (
              <IconButton
                icon={<Lock />}
                label={`Make ${label} the latest. ${planLockText('versions')}`}
                onClick={() => undefined}
              />
            )}
            <IconButton
              icon={<Trash2 />}
              label={`Delete ${label}`}
              danger
              disabled={isBusy}
              onClick={() => setIsConfirming((open) => !open)}
            />
          </>
        )}
      </div>
      {isConfirming && (
        <ConfirmDialog
          message={`Delete ${label} (${details})? It cannot be undone.`}
          variant="danger"
          confirmLabel={`Delete ${label}`}
          disabled={isBusy}
          onConfirm={() => void run(() => deleteVersion(version.version))}
          onCancel={() => setIsConfirming(false)}
        />
      )}
      {error && <p role="alert" className="mv-error">{error}</p>}
    </div>
  );
}
