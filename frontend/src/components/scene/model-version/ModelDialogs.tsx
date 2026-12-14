'use client';

/** Mounts the dialog about the model that `modelStore.modelDialog` names. */

import { useModelStore } from '@/store';
import { ImportOptionsDialog } from './ImportOptionsDialog';
import { ImportWarningsDialog } from './ImportWarningsDialog';

/**
 * ModelDialogs
 *
 * Mount once. The storage dialog of step S2.9 belongs here: `modelDialog === 'storage'` is set by "Free space…" of
 * the upload strip, and closing it is `setModelDialog(null)`.
 *
 * Usage:
 * ```tsx
 * {canEdit && <ModelDialogs />}
 * ```
 */
export function ModelDialogs() {
  const dialog = useModelStore((s) => s.modelDialog);
  const close = () => useModelStore.getState().setModelDialog(null);
  if (dialog === 'importOptions') return <ImportOptionsDialog onClose={close} />;
  if (dialog === 'warnings') return <ImportWarningsDialog onClose={close} />;
  return null;
}
