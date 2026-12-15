'use client';

/** "Storage: 6.2 of 10 GB": how much model storage is used; a click opens the storage dialog. */

import { useEffect } from 'react';
import { useCanEdit } from '@/hooks/useCanEdit';
import { usageLevel } from '@/lib/project/storage-selection';
import { useModelStore, useStorageStore } from '@/store';
import { formatUsage } from '@/utils/formatBytes';

const LEVEL_NOTE = { normal: '', warning: ' (almost full)', full: ' (full)' } as const;

/**
 * Shows nothing until the usage is known, and nothing to visitors of a shared project.
 *
 * Usage:
 * ```tsx
 * <StorageUsageLine />
 * ```
 */
export function StorageUsageLine() {
  const canEdit = useCanEdit();
  const usage = useStorageStore((s) => s.usage);
  useEffect(() => {
    if (canEdit) void useStorageStore.getState().load();
  }, [canEdit]);

  if (!canEdit || !usage) return null;
  const level = usageLevel(usage);
  return (
    <button
      type="button"
      className="storage-line"
      data-level={level}
      onClick={() => useModelStore.getState().setModelDialog('storage')}
    >
      Storage: {formatUsage(usage.used_bytes, usage.limit_bytes)}{LEVEL_NOTE[level]}
    </button>
  );
}
