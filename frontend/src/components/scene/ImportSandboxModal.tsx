'use client';

/** Modal shown when a project is opened from a non-empty Home stage: import, save as a project, discard or cancel. */

import React, { useEffect, useState } from 'react';
import { ProjectNameForm } from '@/components/scene/ProjectNameForm';
import { UI_BORDER_RADIUS } from '@/utils/constants';

interface ImportSandboxSummary {
  sounds: number;
  listeners: number;
  gridListeners: number;
}

interface ImportSandboxModalProps {
  open: boolean;
  projectName: string;
  summary: ImportSandboxSummary;
  busy?: boolean;
  onImport: () => void;
  /** Save the Home work as a project of its own, then open the chosen one. */
  onSaveAndOpen: (name: string) => void;
  onStartFresh: () => void;
  onCancel: () => void;
}

/**
 * ImportSandboxModal
 *
 * Shown when a project is opened from the Home stage while that still holds work.
 *
 * Usage:
 * ```tsx
 * <ImportSandboxModal open={!!pending} projectName="Office" summary={{...}}
 *   onImport={...} onStartFresh={...} onCancel={...} />
 * ```
 */
export function ImportSandboxModal({
  open,
  projectName: openedName,
  summary,
  busy = false,
  onImport,
  onSaveAndOpen,
  onStartFresh,
  onCancel,
}: ImportSandboxModalProps) {
  // Naming step of "save as a project".
  const [naming, setNaming] = useState(false);
  useEffect(() => {
    if (!open) setNaming(false);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onCancel]);

  if (!open) return null;

  const parts: string[] = [];
  if (summary.sounds > 0) parts.push(`${summary.sounds} sound${summary.sounds === 1 ? '' : 's'}`);
  if (summary.listeners > 0) parts.push(`${summary.listeners} listener${summary.listeners === 1 ? '' : 's'}`);
  if (summary.gridListeners > 0) parts.push(`${summary.gridListeners} listener grid${summary.gridListeners === 1 ? '' : 's'}`);

  return (
    <div
      role="dialog"
      aria-modal="true"
      className="absolute inset-0 z-50 flex items-center justify-center pointer-events-auto"
      style={{ backgroundColor: 'color-mix(in srgb, var(--background) 62%, transparent)' }}
      onClick={onCancel}
    >
      <div
        className="frosted-surface backdrop-blur-lg backdrop-saturate-150 shadow-lg"
        style={{
          width: 'min(92vw, 26rem)',
          border: '1px solid var(--color-overlay-border)',
          borderRadius: `${UI_BORDER_RADIUS.MD}px`,
          background: 'var(--color-overlay-bg)',
          padding: 14,
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <p className="text-sm font-semibold text-foreground">Open “{openedName}”</p>
        <p className="text-xs mt-2 text-secondary-hover">
          {parts.length > 0
            ? `Your Home stage contains ${parts.join(', ')}.`
            : 'Your Home stage has unsaved work.'}{' '}
          Import it into this project, or save it as a project of its own.
        </p>
        <p className="text-[11px] mt-1 text-secondary-hover opacity-80">
          Only sounds and listeners are imported (simulations and analysis stay on the Home stage).
        </p>

        <div className="flex flex-col gap-2 mt-4">
          <button
            type="button"
            disabled={busy}
            onClick={onImport}
            className="w-full py-1.5 text-xs font-medium rounded transition-colors disabled:opacity-40"
            style={{ background: 'var(--color-primary)', color: 'var(--color-on-blue)', borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
          >
            Import into this project
          </button>
          {naming ? (
            <ProjectNameForm confirmLabel="Save &amp; open" busy={busy} onSubmit={onSaveAndOpen} onCancel={() => setNaming(false)} />
          ) : (
            <button
              type="button"
              disabled={busy}
              onClick={() => setNaming(true)}
              className="w-full py-1.5 text-xs font-medium rounded transition-colors disabled:opacity-40"
              style={{ background: 'var(--color-secondary-lighter)', color: 'var(--foreground)', borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
            >
              Save as its own project, then open
            </button>
          )}
          <div className="flex gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={onStartFresh}
              className="flex-1 py-1.5 text-xs font-medium rounded transition-colors disabled:opacity-40"
              style={{ background: 'var(--color-secondary-lighter)', color: 'var(--foreground)', borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
            >
              Discard &amp; open
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="flex-1 py-1.5 text-xs font-medium rounded transition-colors disabled:opacity-40"
              style={{ background: 'var(--color-secondary-lighter)', color: 'var(--foreground)', borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
            >
              Cancel
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
