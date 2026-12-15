'use client';

/** Mounts the dialog about the model that `modelStore.modelDialog` names. */

import { useModelStore } from '@/store';
import { ConnectRhinoDialog } from './ConnectRhinoDialog';
import { ImportOptionsDialog } from './ImportOptionsDialog';
import { ImportWarningsDialog } from './ImportWarningsDialog';

/**
 * ModelDialogs
 *
 * Mount once. `modelDialog === 'storage'` is not among them: the page mounts `StorageDialog`, which also opens and
 * leaves projects.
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
  if (dialog === 'connectRhino') return <ConnectRhinoDialog onClose={close} />;
  return null;
}
