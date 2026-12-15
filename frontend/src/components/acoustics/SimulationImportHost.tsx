'use client';

/**
 * SimulationImportHost
 *
 * Mounted once (page root). Owns the simulation import (`useSimulationImport`) and shows its dialog when the
 * add-simulation menu asks for it (`openSimulationImport`) or when a .zip is dropped anywhere on a project page that
 * nothing else took. Renders nothing without a project, or where the page cannot edit (share view).
 */

import { useCallback, useEffect, useState } from 'react';
import { SimulationImportDialog } from '@/components/acoustics/SimulationImportDialog';
import { useCanEdit } from '@/hooks/useCanEdit';
import { useSimulationImport } from '@/hooks/useSimulationImport';
import { onOpenSimulationImport } from '@/lib/acoustics/simulation-import-dialog';
import { useModelStore } from '@/store';
import { SIMULATION_IMPORT } from '@/utils/constants';

const isZip = (file: File) => file.name.toLowerCase().endsWith(SIMULATION_IMPORT.EXTENSION);
const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files');

export function SimulationImportHost() {
  const canEdit = useCanEdit();
  const projectId = useModelStore((s) => s.project?.project_id ?? null);
  const enabled = canEdit && projectId !== null;
  const { state, isBusy, importFile, cancel, reset } = useSimulationImport(projectId);
  const [open, setOpen] = useState(false);

  const show = useCallback((file: File | null) => {
    setOpen(true);
    if (!file) return;
    if (isBusy) return; // one import at a time: the dialog shows the running one
    reset();
    void importFile(file);
  }, [importFile, isBusy, reset]);

  useEffect(() => (enabled ? onOpenSimulationImport(show) : undefined), [enabled, show]);

  // A .zip dropped on the page outside every drop zone (they call preventDefault).
  useEffect(() => {
    if (!enabled) return;
    const onDragOver = (e: DragEvent) => {
      if (hasFiles(e) && !e.defaultPrevented) e.preventDefault(); // allows the drop
    };
    const onDrop = (e: DragEvent) => {
      if (e.defaultPrevented || !hasFiles(e)) return;
      e.preventDefault(); // never let the browser open the file in place of the app
      const file = e.dataTransfer?.files?.[0];
      if (file && isZip(file)) show(file);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [enabled, show]);

  if (!enabled || !open) return null;
  return (
    <SimulationImportDialog
      state={state}
      onFile={(file) => show(file)}
      onCancelImport={cancel}
      onClose={() => {
        setOpen(false);
        if (!isBusy) reset();
      }}
    />
  );
}
