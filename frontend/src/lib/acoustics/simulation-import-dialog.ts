/**
 * Opens the "Import simulation" dialog from anywhere (the add-simulation menus), optionally with a file already chosen.
 * `SimulationImportHost` listens; there is one per page.
 */

type OpenListener = (file: File | null) => void;

const listeners = new Set<OpenListener>();

export function openSimulationImport(file: File | null = null): void {
  for (const listener of listeners) listener(file);
}

/** Returns the unsubscribe function. */
export function onOpenSimulationImport(listener: OpenListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
