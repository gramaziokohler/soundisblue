'use client';

/** A confirmation before an administrator's action that others feel (blocking an account, revoking a link). */

import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ModalShell } from '@/components/ui/ModalShell';

export interface AdminConfirmProps {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * Usage:
 * ```tsx
 * {asking && <AdminConfirm title="Block" message="…" confirmLabel="Block" onConfirm={block} onCancel={close} />}
 * ```
 */
export function AdminConfirm({ title, message, confirmLabel, onConfirm, onCancel }: AdminConfirmProps) {
  return (
    <ModalShell title={title} onClose={onCancel}>
      <ConfirmDialog message={message} confirmLabel={confirmLabel} variant="danger" onConfirm={onConfirm} onCancel={onCancel} />
    </ModalShell>
  );
}
