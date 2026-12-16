'use client';

/**
 * SimulationImportDialog
 *
 * Import a simulation exported by compas_acoustics (Grasshopper or Python) as a .zip: drop or pick the file, watch the
 * upload and the server's check, then read what was made (a completed simulation card, its listeners, sound cards
 * without audio, materials) and the warnings (objects not found in the model, responses without level, …).
 *
 * Presentational: `SimulationImportHost` owns the import (`useSimulationImport`), so closing the dialog does not stop it.
 */

import { useState } from 'react';
import { ModalShell } from '@/components/ui/ModalShell';
import { FileDropRow } from '@/components/ui/FileDropRow';
import { Notice } from '@/components/ui/Notice';
import type { SimulationImportState } from '@/hooks/useSimulationImport';
import { SIMULATION_IMPORT, UI_BORDER_RADIUS } from '@/utils/constants';

interface SimulationImportDialogProps {
  state: SimulationImportState;
  onFile: (file: File) => void;
  onCancelImport: () => void;
  onClose: () => void;
}

const MB = 1024 ** 2;

function progressOf(state: SimulationImportState): { value: number; text: string } {
  if (state.phase === 'uploading') {
    const value = state.totalBytes > 0 ? Math.round((100 * state.sentBytes) / state.totalBytes) : 0;
    return { value, text: `Uploading… ${(state.sentBytes / MB).toFixed(1)} of ${(state.totalBytes / MB).toFixed(1)} MB` };
  }
  return { value: state.progress, text: state.statusText || 'Queued…' };
}

export function SimulationImportDialog({ state, onFile, onCancelImport, onClose }: SimulationImportDialogProps) {
  const [isDragging, setIsDragging] = useState(false);
  const busy = state.phase === 'uploading' || state.phase === 'importing';
  const progress = busy ? progressOf(state) : null;

  return (
    <ModalShell title="Import simulation" onClose={onClose} width={SIMULATION_IMPORT.DIALOG_WIDTH}>
      <div className="flex flex-col gap-3">
        <p className="text-[11px] text-secondary-hover">
          A simulation exported by compas_acoustics (Grasshopper or Python) as a .zip: its impulse responses, settings,
          listeners, sources and materials become a completed simulation card. Objects are matched to this project&apos;s
          model by their Rhino id, else by name.
        </p>

        {state.phase !== 'done' && (
          <FileDropRow
            inputId="simulation-import-file"
            accept={SIMULATION_IMPORT.ACCEPT}
            acceptLabel={SIMULATION_IMPORT.ACCEPT_LABEL}
            label={state.fileName ?? 'Import file'}
            isDragging={isDragging}
            isUploading={busy}
            onFileChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) onFile(file);
            }}
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={(e) => { e.preventDefault(); setIsDragging(false); }}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) onFile(file);
            }}
          />
        )}

        {progress && (
          <div className="flex flex-col gap-1">
            <div className="h-1 w-full overflow-hidden" style={{ background: 'var(--color-secondary-lighter)', borderRadius: `${UI_BORDER_RADIUS.SM}px` }}>
              <div className="h-full transition-all" style={{ width: `${Math.max(2, progress.value)}%`, background: 'var(--color-primary)' }} />
            </div>
            <span className="text-[10px] text-secondary-hover">{progress.text}</span>
          </div>
        )}

        {state.phase === 'done' && (
          <span className="text-xs text-foreground">
            {state.applied
              ? `${state.fileName} is imported: its simulation card is in the acoustics section.`
              : `${state.fileName} was imported into a project that is not open now: open it again and import the file there.`}
          </span>
        )}

        {state.warnings.map((warning) => <Notice key={warning} type="warning" message={warning} />)}

        {state.error && <p className="text-[10px] font-medium" style={{ color: 'var(--color-error)' }}>{state.error}</p>}

        <div className="flex gap-2">
          {busy && (
            <button
              type="button"
              onClick={onCancelImport}
              className="flex-1 py-1.5 text-xs font-medium rounded transition-colors"
              style={{ background: 'var(--color-secondary-lighter)', color: 'var(--foreground)', borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
            >
              Cancel import
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="flex-1 py-1.5 text-xs font-medium rounded transition-colors"
            style={{ background: 'var(--color-primary)', color: 'var(--color-on-blue)', borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
          >
            {busy ? 'Hide' : 'Close'}
          </button>
        </div>
      </div>
    </ModalShell>
  );
}
