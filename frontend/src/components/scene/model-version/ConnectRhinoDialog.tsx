'use client';

/** "Connect Rhino": a pairing code for the Rhino plugin, and the Rhino installs paired so far with a revoke each. */

import { useCallback, useEffect, useState } from 'react';
import { ModalShell } from '@/components/ui/ModalShell';
import { EmptyState } from '@/components/ui/EmptyState';
import { Spinner } from '@/components/ui/Spinner';
import { formatRelativeTime } from '@/components/scene/modelBrowserShared';
import { apiService } from '@/services/api';
import { notifyError } from '@/store';
import type { PluginDevice } from '@/types';
import { RHINO_CONNECT } from '@/utils/constants';

/** "4:59" */
function formatRemaining(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

interface PairingCode {
  code: string;
  expiresAt: number;
}

/** The pairing code with its countdown; asks for a new one on mount and on "New code". */
function PairingCodeBlock() {
  const [code, setCode] = useState<PairingCode | null>(null);
  const [error, setError] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [copied, setCopied] = useState(false);

  const requestCode = useCallback(() => {
    setError(false);
    setCode(null);
    setCopied(false);
    apiService.createPluginPairingCode().then(
      (created) => {
        setNow(Date.now());
        setCode({ code: created.code, expiresAt: Date.now() + created.expires_in_s * 1000 });
      },
      () => setError(true),
    );
  }, []);

  useEffect(requestCode, [requestCode]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), RHINO_CONNECT.TICK_MS);
    return () => clearInterval(timer);
  }, []);

  if (error) {
    return (
      <EmptyState
        message="Couldn't create a code."
        action={<button type="button" className="mv-btn" onClick={requestCode}>Try again</button>}
      />
    );
  }
  if (!code) {
    return <div className="flex items-center gap-2 mv-muted"><Spinner size={12} /> Creating a code…</div>;
  }

  const remaining = (code.expiresAt - now) / 1000;
  const expired = remaining <= 0;
  const shown = `${code.code.slice(0, RHINO_CONNECT.CODE_GROUP)} ${code.code.slice(RHINO_CONNECT.CODE_GROUP)}`;
  const copy = () => {
    navigator.clipboard.writeText(code.code).then(
      () => setCopied(true),
      () => notifyError('Could not copy the code: select it and copy it by hand.', 'warning'),
    );
  };

  return (
    <div className="card-stack">
      <p className="mv-muted">{RHINO_CONNECT.INSTRUCTION}</p>
      <div className="flex items-center gap-3">
        <span
          className={`font-mono text-2xl font-semibold tracking-widest select-all ${expired ? 'mv-muted line-through' : ''}`}
          aria-label={`Pairing code ${code.code.split('').join(' ')}`}
        >
          {shown}
        </span>
        {!expired && (
          <button type="button" className="mv-btn" onClick={copy}>{copied ? 'Copied' : 'Copy'}</button>
        )}
      </div>
      <div className="flex items-center gap-2">
        <span className="mv-hint flex-1">
          {expired ? 'This code has expired.' : `Expires in ${formatRemaining(remaining)}. Single use.`}
        </span>
        <button type="button" className={expired ? 'mv-btn mv-btn--primary' : 'mv-btn'} onClick={requestCode}>
          New code
        </button>
      </div>
    </div>
  );
}

/** Rhino installs paired with this account; revoking one disconnects it at its next call. */
function DeviceList() {
  const [devices, setDevices] = useState<PluginDevice[] | null>(null);
  const [revoking, setRevoking] = useState<string | null>(null);

  const load = useCallback(() => {
    apiService.getPluginDevices().then(setDevices, () => {
      setDevices([]);
      notifyError('Could not list the paired Rhino installs.', 'warning');
    });
  }, []);

  useEffect(load, [load]);

  const revoke = (device: PluginDevice) => {
    setRevoking(device.device_id);
    apiService.revokePluginDevice(device.device_id).then(
      () => setDevices((list) => list?.filter((d) => d.device_id !== device.device_id) ?? null),
      () => notifyError(`Could not revoke ${device.device_name}.`),
    ).finally(() => setRevoking(null));
  };

  return (
    <div className="card-stack">
      <div className="flex items-center gap-2">
        <span className="card-label flex-1">Paired Rhino installs</span>
        <button type="button" className="mv-btn" onClick={load}>Refresh</button>
      </div>
      {devices === null && <div className="flex items-center gap-2 mv-muted"><Spinner size={12} /> Loading…</div>}
      {devices?.length === 0 && <EmptyState message="No Rhino paired yet." />}
      {devices?.map((device) => (
        <div key={device.device_id} className="flex items-center gap-2">
          <span className="min-w-0 flex-1">
            <span className="block truncate">{device.device_name}</span>
            <span className="mv-hint block">
              Paired {formatRelativeTime(device.created_at)}
              {device.last_used_at && ` · last used ${formatRelativeTime(device.last_used_at)}`}
            </span>
          </span>
          <button
            type="button"
            className="mv-btn"
            disabled={revoking === device.device_id}
            onClick={() => revoke(device)}
          >
            Revoke
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * ConnectRhinoDialog
 *
 * Mounted by `ModelDialogs` (editors only). A code is created each time the dialog opens; the device list is read
 * on open and on "Refresh", so a Rhino that just paired appears after a refresh.
 *
 * Usage:
 * ```tsx
 * {dialog === 'connectRhino' && <ConnectRhinoDialog onClose={close} />}
 * ```
 */
export function ConnectRhinoDialog({ onClose }: { onClose: () => void }) {
  return (
    <ModalShell title="Connect Rhino" onClose={onClose}>
      <div className="card-stack--md text-xs">
        <PairingCodeBlock />
        <DeviceList />
        <div className="flex justify-end">
          <button type="button" className="mv-btn" onClick={onClose}>Close</button>
        </div>
      </div>
    </ModalShell>
  );
}
