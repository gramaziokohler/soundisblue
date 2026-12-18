'use client';

/** DAW dock toolbar with zoom, snap mode and soundscape export format controls. */

import { useCanEdit } from '@/hooks/useCanEdit';
import { useState, useCallback, useEffect, useRef, useLayoutEffect } from 'react';
import { createPortal } from 'react-dom';
import { BarButton } from '@/components/ui/BarButton';
import { HoverTip } from '@/components/ui/HoverTip';
import { Icon } from '@/components/ui/Icon';
import { AMBISONIC, DAW, SCENE_BOTTOM_BAR } from '@/utils/constants';
import type { SnapMode } from './daw-snap';
import type { ExportFormat } from '@/lib/audio/SoundscapeExporter';
import { MIX_EXPORT_ORDER_LABEL, type MixExportOrder } from '@/lib/audio/utils/mix-export-order';
const EXPORT_FORMATS = [
  { fmt: 'mono', label: 'Mono', desc: 'W channel from ambisonic mix at camera position (24-bit)', minOrder: 0, divided: false },
  { fmt: 'binaural', label: 'Binaural', desc: 'HRTF spatialized binaural decoding at camera position (2ch, 24-bit)', minOrder: 1, divided: false },
  {
    fmt: 'ambisonic',
    label: 'Ambisonics',
    desc: 'Raw B-format ACN/SN3D at camera position (24-bit). Same order as the active simulation; 3rd order in Anechoic and Resonance.',
    minOrder: 1,
    divided: false,
  },
  {
    fmt: 'stems',
    label: 'Dry tracks',
    desc: 'Zip of 16-bit mono FLAC files, one per track, full timeline with silence. A track played from several objects becomes one file per position. No room and no distance. Volume is soundset.json volume (Three.js setVolume). A global bed includes the position used when Global is off.',
    minOrder: 0,
    divided: true,
  },
] as const satisfies ReadonlyArray<{ fmt: ExportFormat; label: string; desc: string; minOrder: number; divided?: boolean }>;

interface DAWBarControlsProps {
  onZoomChange: (updater: (prev: number) => number) => void;
  /** The whole timeline fills the dock width (no manual zoom). */
  isFitted: boolean;
  /** Drop the manual zoom: fit the whole timeline to the dock width. */
  onFit: () => void;
  snapMode: SnapMode;
  onSnapModeChange: (m: SnapMode) => void;
  onDownload?: (format: ExportFormat) => Promise<void>;
  /** Order of the "Ambisonics" export (0 = mono simulation: no ambisonic field). */
  mixExportOrder?: MixExportOrder;
}

/**
 * DAW controls shown in the scene bottom bar (right of "Timeline") while the
 * dock is expanded: snap magnet, horizontal zoom and mix export. DAWDock
 * portals this into the bar's DAW slot, so the state stays owned by the dock.
 */
export function DAWBarControls({
  onZoomChange,
  isFitted,
  onFit,
  snapMode,
  onSnapModeChange,
  onDownload,
  mixExportOrder = AMBISONIC.ORDER.TOA,
}: DAWBarControlsProps) {
  const [isDownloading, setIsDownloading] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuLeft, setMenuLeft] = useState<number | null>(null);
  const anchorRef = useRef<HTMLSpanElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const handleDownload = useCallback(async (format: ExportFormat) => {
    if (!onDownload) return;
    setIsDownloading(true);
    setMenuOpen(false);
    try { await onDownload(format); } finally { setIsDownloading(false); }
  }, [onDownload]);

  // `.bar-popover` already sits just above the bar; right-align it to the download button.
  useLayoutEffect(() => {
    if (!menuOpen || !menuRef.current || !anchorRef.current) { setMenuLeft(null); return; }
    const right = anchorRef.current.getBoundingClientRect().right;
    const w = menuRef.current.offsetWidth;
    const margin = 8;
    setMenuLeft(Math.max(margin, Math.min(right - w, window.innerWidth - w - margin)));
  }, [menuOpen]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = (e: PointerEvent) => {
      const t = e.target as Node;
      if (menuRef.current?.contains(t) || anchorRef.current?.contains(t)) return;
      setMenuOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [menuOpen]);

  // Share view: zoom only — no snap (edits clips) and no export.
  const canEdit = useCanEdit();

  return (
    <>
      <div className="scene-bottom-bar__sep" />
      {canEdit && (
      <BarButton
        onClick={() => onSnapModeChange(snapMode === 'on' ? 'off' : 'on')}
        active={snapMode === 'on'}
        title={snapMode === 'on' ? 'Snap enabled' : 'Snap disabled'}
        icon={
          <Icon>
            <path d="m6 15-4-4 6.75-6.77a7.79 7.79 0 0 1 11 11L13 22l-4-4 6.39-6.36a2.14 2.14 0 0 0-3-3L6 15" />
            <path d="m5 8 4 4" />
            <path d="m12 15 4 4" />
          </Icon>
        }
      />
      )}
      <BarButton
        onClick={() => onZoomChange((p) => p * DAW.WHEEL_ZOOM_OUT)}
        title="Zoom out (horizontal)"
        icon={<Icon><line x1="5" y1="12" x2="19" y2="12" /></Icon>}
      />
      <BarButton
        onClick={onFit}
        active={isFitted}
        title={isFitted ? 'The whole timeline fits the width' : 'Fit the whole timeline to the width'}
        label="Fit"
        icon={null}
      />
      <BarButton
        onClick={() => onZoomChange((p) => p * DAW.WHEEL_ZOOM_IN)}
        title="Zoom in (horizontal)"
        icon={<Icon><line x1="12" y1="5" x2="12" y2="19" /><line x1="5" y1="12" x2="19" y2="12" /></Icon>}
      />
      {canEdit && onDownload && (
        <span ref={anchorRef} className="flex items-center">
          <BarButton
            onClick={() => setMenuOpen((o) => !o)}
            active={menuOpen}
            disabled={isDownloading}
            title={isDownloading ? 'Exporting…' : 'Download timeline mix'}
            icon={
              <Icon>
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </Icon>
            }
          />
        </span>
      )}
      {menuOpen && createPortal(
        <div
          ref={menuRef}
          className="bar-popover"
          role="menu"
          style={{
            left: menuLeft ?? 0, zIndex: SCENE_BOTTOM_BAR.Z_INDEX,
            visibility: menuLeft === null ? 'hidden' : 'visible', padding: '4px 0', width: 'fit-content',
          }}
        >
          {EXPORT_FORMATS.map(({ fmt, label, desc, minOrder, divided }) => {
            const disabled = minOrder > mixExportOrder;
            // The ambisonic row names the order it will write (none for a mono simulation).
            const orderHint = fmt === 'ambisonic' && mixExportOrder !== 0
              ? `${MIX_EXPORT_ORDER_LABEL[mixExportOrder].ordinal} order · ${(mixExportOrder + 1) ** 2} ch`
              : null;
            return (
              <HoverTip key={fmt} label={label} note={desc}>
                <button
                  type="button"
                  role="menuitem"
                  disabled={disabled}
                  onClick={() => handleDownload(fmt)}
                  className={`block w-full text-left px-3 py-1.5 text-[11px] whitespace-nowrap enabled:hover:bg-[var(--color-border)] disabled:cursor-not-allowed disabled:text-[var(--color-text-3)]${divided ? ' border-t border-[var(--color-border)] mt-1' : ''}`}
                >
                  {label}
                  {orderHint && <span className="ml-2 text-[var(--color-text-3)]">{orderHint}</span>}
                </button>
              </HoverTip>
            );
          })}
        </div>,
        document.body,
      )}
    </>
  );
}
