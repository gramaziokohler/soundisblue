'use client';

/** Question after another tab or device saved the open project first: take its version, or keep this one. */

import { createPortal } from 'react-dom';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { MODAL_SHELL, SCENE_SAVE, UI_BORDER_RADIUS } from '@/utils/constants';

interface SaveConflictDialogProps {
  isSaving: boolean;
  onLoadSaved: () => void;
  onOverwrite: () => void;
}

/**
 * It has no way out but the two answers: until then nothing is saved, and a dialog that was clicked away
 * would leave the user editing a scene that goes nowhere.
 *
 * Usage:
 * ```tsx
 * {hasConflict && <SaveConflictDialog isSaving={saving} onLoadSaved={reload} onOverwrite={overwrite} />}
 * ```
 */
export function SaveConflictDialog({ isSaving, onLoadSaved, onOverwrite }: SaveConflictDialogProps) {
  return createPortal(
    <div
      role="alertdialog"
      aria-modal="true"
      aria-label={SCENE_SAVE.CONFLICT_TITLE}
      className="fixed inset-0 flex items-center justify-center pointer-events-auto"
      style={{
        zIndex: MODAL_SHELL.Z_INDEX,
        backgroundColor: 'color-mix(in srgb, var(--background) 62%, transparent)',
      }}
    >
      <div
        className="shadow-lg"
        style={{
          width: `min(92vw, ${MODAL_SHELL.DEFAULT_WIDTH})`,
          padding: MODAL_SHELL.PADDING_PX,
          borderRadius: `${UI_BORDER_RADIUS.MD}px`,
          border: '1px solid var(--color-overlay-border)',
          background: 'var(--background)',
        }}
      >
        <p className="text-sm font-semibold text-foreground mb-2">{SCENE_SAVE.CONFLICT_TITLE}</p>
        <ConfirmDialog
          cancelLabel={SCENE_SAVE.CONFLICT_LOAD}
          confirmLabel={SCENE_SAVE.CONFLICT_OVERWRITE}
          disabled={isSaving}
          onCancel={onLoadSaved}
          onConfirm={onOverwrite}
        >
          <p className="text-xs text-foreground">{SCENE_SAVE.CONFLICT_TEXT}</p>
        </ConfirmDialog>
      </div>
    </div>,
    document.body,
  );
}
