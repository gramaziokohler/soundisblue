/** Hook holding the composer's single source mode choices: the anechoic recordings, imported files and the selection. */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { listAnechoicSounds } from '@/lib/audio/anechoic-sounds';
import { notifyError } from '@/store';
import type { AnechoicSound, SourceSoundChoice } from '@/types/sceneWorkflow';
import { newConfigId } from '@/utils/config-id';
import { SIMPLE_MODE } from '@/utils/constants';

type FileChoice = Extract<SourceSoundChoice, { kind: 'file' }>;

export interface SourceSelection {
  /** Every chip, recordings first, then imported files. */
  choices: SourceSoundChoice[];
  /** Selected choices, in the order they were picked. */
  selected: SourceSoundChoice[];
  isSelected: (id: string) => boolean;
  toggle: (id: string) => void;
  /** Import the user's own files; they are selected at once. */
  addFiles: (files: File[]) => void;
  /** Drop an imported file (and its selection). */
  remove: (id: string) => void;
  clearSelection: () => void;
}

/**
 * Choices of the composer's single source mode. The recordings are fetched the
 * first time `enabled` is true (once per page); imported files live as long as
 * the composer.
 *
 * Usage:
 * ```tsx
 * const sources = useSourceSelection(mode === 'source');
 * sources.choices.map((c) => <Chip on={sources.isSelected(c.id)} onClick={() => sources.toggle(c.id)} />);
 * ```
 */
export function useSourceSelection(enabled: boolean): SourceSelection {
  const [samples, setSamples] = useState<AnechoicSound[]>([]);
  const [imports, setImports] = useState<FileChoice[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);

  // One failure toast per composer: switching modes retries quietly.
  const reported = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    listAnechoicSounds()
      .then((list) => {
        if (alive) setSamples(list);
      })
      .catch((err: unknown) => {
        if (!alive || reported.current) return;
        reported.current = true;
        notifyError(`${SIMPLE_MODE.SOURCE_LIBRARY_ERROR}: ${err instanceof Error ? err.message : String(err)}`);
      });
    return () => {
      alive = false;
    };
  }, [enabled]);

  const choices = useMemo<SourceSoundChoice[]>(
    () => [...samples.map((sample) => ({ kind: 'sample' as const, id: `sample:${sample.id}`, sample })), ...imports],
    [samples, imports],
  );

  const selected = useMemo(
    () => selectedIds.flatMap((id) => choices.filter((c) => c.id === id)),
    [selectedIds, choices],
  );

  const isSelected = useCallback((id: string) => selectedIds.includes(id), [selectedIds]);

  const toggle = useCallback((id: string) => {
    setSelectedIds((ids) => (ids.includes(id) ? ids.filter((i) => i !== id) : [...ids, id]));
  }, []);

  const addFiles = useCallback((files: File[]) => {
    const added: FileChoice[] = files.map((file) => ({ kind: 'file', id: `file:${newConfigId()}`, file }));
    setImports((list) => [...list, ...added]);
    setSelectedIds((ids) => [...ids, ...added.map((c) => c.id)]);
  }, []);

  const remove = useCallback((id: string) => {
    setImports((list) => list.filter((c) => c.id !== id));
    setSelectedIds((ids) => ids.filter((i) => i !== id));
  }, []);

  const clearSelection = useCallback(() => setSelectedIds([]), []);

  return { choices, selected, isSelected, toggle, addFiles, remove, clearSelection };
}
