'use client';

/** Hook that tells what the bottom-bar pill shows of the open project's model. */

import { useModelStore } from '@/store';

export interface ModelPillInfo {
  /** File the model on screen was imported from. */
  modelName: string | null;
  /** True when the user chose an older version (not following the latest). */
  isPinned: boolean;
}

/** What identifies the open model in the bottom-bar pill and its menu. */
export function useModelPillInfo(): ModelPillInfo {
  const modelName = useModelStore((s) => s.manifest?.source.file_name ?? null);
  const isPinned = useModelStore((s) => s.viewedRevision !== null);
  return { modelName, isPinned };
}
