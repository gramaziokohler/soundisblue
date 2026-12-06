'use client';

/** Floating panel that hosts the ObjectExplorer tree together with its acoustic-layer controls. */

import { useState, useCallback, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { ObjectExplorer } from '@/components/layout/ObjectExplorer';
import { useUIStore } from '@/store/uiStore';
import { useAcousticMaterialStore, useAcousticLayerStore, useSpeckleStore, useAcousticsSimulationStore, captureAcousticSelectionSnapshot } from '@/store';
import { RefreshIcon } from '@/components/ui/Icon';
import { CardButton, CloseIcon } from '@/components/ui/Card';
import { Badge } from '@/components/ui/Badge';
import { HoverTip } from '@/components/ui/HoverTip';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { Info, TriangleAlert } from 'lucide-react';
import {
  OBJECT_EXPLORER_ROW_PADDING_PX,
  objectExplorerAcousticGridStyle,
} from '@/components/scene/objectExplorerAcousticLayout';
import { useViewportScale } from '@/hooks/useViewportScale';
import { useCanEdit } from '@/hooks/useCanEdit';
import { clampToViewport, clampToViewportWidth, clampToViewportHeight, getScale } from '@/utils/scale';
import { SHARE_VIEW, UI_SCALE } from '@/utils/constants';

const MIN_WIDTH = 380;
const MIN_HEIGHT = 200;
const DEFAULT_WIDTH = 460;
const DEFAULT_HEIGHT = 1000;
const HEADER_HEIGHT = 40;
const CONTENT_PADDING = 8;

const PANEL_MARGIN = 24;
/** Panel center as a fraction of viewport width for the default (center-right) placement. */
const DEFAULT_X_CENTER_FRACTION = 0.62;

interface ObjectExplorerPanelProps {
  onClose: () => void;
  isVisible: boolean;
  isRightSidebarExpanded?: boolean;
  rightSidebarWidth?: number;
}

export function ObjectExplorerPanel({ onClose, isVisible, isRightSidebarExpanded = false, rightSidebarWidth = 0 }: ObjectExplorerPanelProps) {
  const scale = useViewportScale();

  const resetAllRef = useRef<(() => void) | null>(null);
  const isAcousticMaterialActive = useAcousticMaterialStore((s) => s.isActive);
  const acousticCardType = useAcousticMaterialStore((s) => s.cardType);
  const selectedAcousticLayerIds = useAcousticLayerStore((s) => s.selectedAcousticLayerIds);
  const autoDetected = useAcousticLayerStore((s) => s.autoDetected);
  const viewMode = useSpeckleStore((s) => s.viewMode);
  const acousticLayerSelectionMode = useUIStore((s) => s.acousticLayerSelectionMode);
  /** While defining the acoustic region, the panel needs more vertical room. */
  const minHeight = acousticLayerSelectionMode ? Math.round(MIN_HEIGHT * 1.5) : MIN_HEIGHT;
  const minHeightRef = useRef(minHeight);
  useEffect(() => { minHeightRef.current = minHeight; }, [minHeight]);
  const hasAcousticRegion = selectedAcousticLayerIds.length > 0;
  const showAcousticColumns = isAcousticMaterialActive && hasAcousticRegion;
  const showScatteringColumn = showAcousticColumns && acousticCardType === 'pyroomacoustics';
  const canEdit = useCanEdit();
  /** Re-assign is an Acoustics-viewmode action only (an edit: never in the share view). */
  const showReassign = canEdit && viewMode === 'acoustic' && hasAcousticRegion;

  // ── Generated card vs live region mismatch ────────────────────────────────
  // The active card snapshots the acoustic region it was generated with. If the
  // user re-assigns a different region afterwards, warn on the Re-assign button
  // and offer to restore the region the card actually used.
  const simulationConfigs = useAcousticsSimulationStore((s) => s.simulationConfigs);
  const activeSimulationIndex = useAcousticsSimulationStore((s) => s.activeSimulationIndex);
  const [showRestoreDialog, setShowRestoreDialog] = useState(false);

  const activeConfig = activeSimulationIndex !== null
    ? simulationConfigs[activeSimulationIndex]
    : undefined;
  const cardAcousticSelection = activeConfig && activeConfig.state === 'completed'
    ? activeConfig.speckleAcousticSelection
    : undefined;

  const acousticRegionMismatch = useMemo(() => {
    if (!cardAcousticSelection) return false;
    const cardIds = [...cardAcousticSelection.nodeIds].sort();
    const liveIds = [...selectedAcousticLayerIds].sort();
    return cardIds.length !== liveIds.length
      || cardIds.some((id, i) => id !== liveIds[i]);
  }, [cardAcousticSelection, selectedAcousticLayerIds]);

  const handleReassignAcoustic = useCallback(() => {
    // Snapshot the current region so the selection phase's Cancel can restore it.
    captureAcousticSelectionSnapshot();
    useAcousticLayerStore.getState().clearAcousticLayer();
    useAcousticMaterialStore.getState().deactivateViewer();
    useUIStore.getState().setAcousticLayerSelectionMode(true);
    useUIStore.getState().setShowObjectExplorer(true);
  }, []);

  // Restore the exact acoustic region the active card was generated with.
  const handleRestoreCardRegion = useCallback(() => {
    const snap = cardAcousticSelection;
    if (snap) {
      useAcousticLayerStore.getState().setAcousticSelection({
        nodeIds: [...snap.nodeIds],
        nodeNames: [...snap.nodeNames],
        geometryIds: [...snap.geometryIds],
        isWholeModel: snap.isWholeModel,
        autoDetected: snap.autoDetected,
      });
      useUIStore.getState().setAcousticLayerSelectionMode(false);
      useUIStore.getState().setShowObjectExplorer(true);
      useSpeckleStore.getState().applyVisibility();
    }
    setShowRestoreDialog(false);
  }, [cardAcousticSelection]);

  const handleReassignClick = useCallback(() => {
    if (acousticRegionMismatch) {
      setShowRestoreDialog(true);
      return;
    }
    handleReassignAcoustic();
  }, [acousticRegionMismatch, handleReassignAcoustic]);

  const handleReassignDifferent = useCallback(() => {
    setShowRestoreDialog(false);
    handleReassignAcoustic();
  }, [handleReassignAcoustic]);

  /** "Re-assign acoustic layer" text button, danger-colored, placed right of the title. */
  const reassignButton = showReassign ? (
    <HoverTip
      label={acousticRegionMismatch
        ? 'This simulation was generated with different acoustic layers — click to restore them'
        : 'Re-assign acoustic layer'}
    >
      <button
        data-no-drag
        onClick={handleReassignClick}
        className="shrink-0 px-1.5 py-0.5 rounded border text-[10px] font-medium whitespace-nowrap transition-colors"
        style={{
          color: 'var(--color-error)',
          borderColor: 'var(--color-error)',
          backgroundColor: 'transparent',
        }}
        onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--color-error-light)')}
        onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
      >
        <span className="flex items-center gap-1">
          {acousticRegionMismatch && (
            <TriangleAlert size={11} strokeWidth={2.5} className="shrink-0" aria-hidden />
          )}
          Re-assign
        </span>
      </button>
    </HoverTip>
  ) : null;

  /** Portal popup: restore the region the active card was generated with. */
  const restoreDialog = showRestoreDialog && typeof document !== 'undefined'
    ? createPortal(
        <div
          className="fixed inset-0 flex items-center justify-center"
          style={{ backgroundColor: 'var(--color-overlay-bg)', zIndex: 10001 }}
          onClick={() => setShowRestoreDialog(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="Restore acoustic layers"
            className="flex flex-col gap-2 rounded shadow-2xl"
            style={{
              width: '340px',
              maxWidth: 'calc(100vw - 32px)',
              padding: '16px',
              backgroundColor: 'var(--color-surface)',
              border: '1.5px solid var(--color-primary)',
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start gap-2">
              <TriangleAlert
                size={16}
                strokeWidth={2.5}
                className="shrink-0 mt-0.5"
                style={{ color: 'var(--color-warning)' }}
                aria-hidden
              />
              <div className="text-sm font-semibold" style={{ color: 'var(--foreground)' }}>
                Acoustic layers were re-assigned
              </div>
            </div>
            <p className="text-xs leading-snug" style={{ color: 'var(--color-secondary-hover)' }}>
              The active simulation was generated with different acoustic layers than the ones
              currently selected. Restore the layers it was generated with?
            </p>
            <ConfirmDialog
              confirmLabel="Restore layers"
              cancelLabel="Re-assign new"
              onConfirm={handleRestoreCardRegion}
              onCancel={handleReassignDifferent}
              solidBackground
            />
          </div>
        </div>,
        document.body,
      )
    : null;

  const panelRef = useRef<HTMLDivElement>(null);

  // Share view: a left click on the model selects only while the panel is open
  // (isModelPickingBlocked); closing it drops that selection.
  useEffect(() => {
    if (!canEdit && !isVisible) useSpeckleStore.getState().clearViewerSelection();
  }, [canEdit, isVisible]);

  // NOTE: initial size is a stable constant (matching SSR) to avoid a hydration
  // mismatch — the fluid viewport-proportional height is applied in the mount
  // effect below. The panel is display:none until positionReady anyway.
  const [position, setPosition] = useState({ x: -DEFAULT_WIDTH, y: 72 });
  const [positionReady, setPositionReady] = useState(false);
  const [size, setSize] = useState({ width: DEFAULT_WIDTH, height: DEFAULT_HEIGHT });

  useEffect(() => {
    const saved = useUIStore.getState().objectExplorerPanel;
    const vp = getScale().viewport;
    const fluidDefaultHeight = Math.max(
      MIN_HEIGHT,
      Math.min(
        Math.max(MIN_HEIGHT, Math.min(vp.height * UI_SCALE.OBJECT_EXPLORER_PANEL_HEIGHT.FRACTION, 1000)),
        vp.height * 0.85,
      ),
    );
    if (saved) {
      const onScreen = saved.x >= -saved.width + 100
        && saved.y >= 0
        && saved.x < vp.width
        && saved.y < vp.height;
      if (onScreen) {
        setPosition({ x: saved.x, y: saved.y });
        setSize({ width: saved.width, height: Math.max(MIN_HEIGHT, saved.height) });
        setPositionReady(true);
        return;
      }
    }
    const sidebarOffset = isRightSidebarExpanded ? rightSidebarWidth + PANEL_MARGIN : PANEL_MARGIN;
    const initWidth = clampToViewportWidth(saved?.width ?? DEFAULT_WIDTH, MIN_WIDTH);
    const initHeight = clampToViewportHeight(saved?.height ?? fluidDefaultHeight, MIN_HEIGHT, PANEL_MARGIN);
    const targetX = scale.viewport.width * DEFAULT_X_CENTER_FRACTION - initWidth / 2;
    const maxX = scale.viewport.width - initWidth - sidebarOffset;
    const targetY = (scale.viewport.height - initHeight) / 2;
    setPosition({
      x: Math.max(PANEL_MARGIN, Math.min(targetX, maxX)),
      y: Math.max(PANEL_MARGIN, Math.min(targetY, scale.viewport.height - initHeight - PANEL_MARGIN)),
    });
    setSize({ width: initWidth, height: initHeight });
    setPositionReady(true);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Preserve the panel's *relative* position across viewport resizes: the
  // absolute pixel position is scaled by the viewport growth/shrink ratio, then
  // clamped so the panel stays on-screen (clamped-fluid sizing). Never mid-drag.
  const lastViewportRef = useRef(scale.viewport);
  useEffect(() => {
    if (!positionReady || isDraggingRef.current || isResizingRef.current) return;
    const cur = scale.viewport;
    const prev = lastViewportRef.current;
    if (prev.width === cur.width && prev.height === cur.height) return;
    lastViewportRef.current = cur;
    const ratioX = prev.width > 0 ? cur.width / prev.width : 1;
    const ratioY = prev.height > 0 ? cur.height / prev.height : 1;
    setSize((s) => ({ ...s, height: clampToViewportHeight(s.height, minHeight, PANEL_MARGIN) }));
    setPosition((p) => {
      const nx = Math.round(p.x * ratioX);
      const ny = Math.round(p.y * ratioY);
      const c = clampToViewport(nx, ny, sizeRef.current.width, sizeRef.current.height, PANEL_MARGIN);
      if (c.x === p.x && c.y === p.y) return p;
      return c;
    });
  }, [scale.viewport.width, scale.viewport.height, positionReady, minHeight]);

  // Grow the panel when the minimum height increases (entering the region-selection
  // phase), so the taller "define the acoustic region" UI always fits.
  useEffect(() => {
    if (!positionReady) return;
    setSize((s) => (s.height < minHeight ? { ...s, height: minHeight } : s));
  }, [minHeight, positionReady]);

  const isDraggingRef = useRef(false);
  const dragStartRef = useRef({ mouseX: 0, mouseY: 0, panelX: 0, panelY: 0 });

  const isResizingRef = useRef(false);
  const resizeStartRef = useRef({ mouseX: 0, mouseY: 0, width: 0, height: 0 });

  const positionRef = useRef(position);
  const sizeRef = useRef(size);
  useEffect(() => { positionRef.current = position; }, [position]);
  useEffect(() => { sizeRef.current = size; }, [size]);

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (isDraggingRef.current) {
        const dx = e.clientX - dragStartRef.current.mouseX;
        const dy = e.clientY - dragStartRef.current.mouseY;
        setPosition({
          x: dragStartRef.current.panelX + dx,
          y: dragStartRef.current.panelY + dy,
        });
      } else if (isResizingRef.current) {
        const dx = e.clientX - resizeStartRef.current.mouseX;
        const dy = e.clientY - resizeStartRef.current.mouseY;
        setSize({
          width: Math.max(MIN_WIDTH, resizeStartRef.current.width + dx),
          height: Math.max(minHeightRef.current, resizeStartRef.current.height + dy),
        });
      }
    };

    const handleMouseUp = () => {
      if (isDraggingRef.current || isResizingRef.current) {
        const p = positionRef.current;
        const s = sizeRef.current;
        useUIStore.getState().setObjectExplorerPanel({ x: p.x, y: p.y, width: s.width, height: s.height });
      }
      isDraggingRef.current = false;
      isResizingRef.current = false;
    };

    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
    return () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
    };
  }, []);

  const handleDragStart = useCallback((e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('[data-no-drag]')) return;
    isDraggingRef.current = true;
    dragStartRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      panelX: positionRef.current.x,
      panelY: positionRef.current.y,
    };
    e.preventDefault();
  }, []);

  const handleResizeStart = useCallback((e: React.MouseEvent) => {
    const rect = panelRef.current?.getBoundingClientRect();
    isResizingRef.current = true;
    resizeStartRef.current = {
      mouseX: e.clientX,
      mouseY: e.clientY,
      width: rect?.width ?? sizeRef.current.width,
      height: rect?.height ?? sizeRef.current.height,
    };
    e.preventDefault();
    e.stopPropagation();
  }, []);

  return (
    <div
      ref={panelRef}
      id="object-explorer-panel"
      className="fixed flex flex-col shadow-2xl"
      style={{
        left: position.x,
        top: position.y,
        width: size.width,
        height: 'auto',
        maxHeight: size.height,
        zIndex: 9999,
        display: (isVisible && positionReady) ? 'flex' : 'none',
        backgroundColor: 'var(--background)',
        border: '1.5px solid var(--color-primary)',
        borderRadius: '8px',
        overflow: 'hidden',
      }}
    >
      {/* Blur backdrop layer rendered as a pseudo-backdrop via box-shadow on a sibling */}
      <div
        style={{
          position: 'absolute',
          inset: 0,
          borderRadius: '8px',
          backdropFilter: 'blur(4px)',
          WebkitBackdropFilter: 'blur(4px)',
          pointerEvents: 'none',
          zIndex: -1,
        }}
      />

      {/* Header — drag handle */}
      {showAcousticColumns ? (
        <div
          className="flex-shrink-0 min-w-0"
          style={{
            height: `${HEADER_HEIGHT}px`,
            paddingLeft: `${OBJECT_EXPLORER_ROW_PADDING_PX}px`,
            paddingRight: `${OBJECT_EXPLORER_ROW_PADDING_PX}px`,
            borderBottom: '1px solid var(--color-secondary-light)',
            cursor: 'grab',
            userSelect: 'none',
            backgroundColor: 'var(--background)',
            ...objectExplorerAcousticGridStyle(showScatteringColumn),
          }}
          onMouseDown={handleDragStart}
        >
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="text-sm font-semibold text-foreground truncate min-w-0">Object Explorer</span>
            {autoDetected && canEdit && (
              <Badge variant="primary" title="Auto-selected from a layer named 'Acoustics'">
                <Info size={10} strokeWidth={3} />
              </Badge>
            )}
            {reassignButton}
          </div>
          <span className="pr-6 text-[10px] text-primary whitespace-nowrap text-right justify-self-end">
            Acoustic material
          </span>
          {showScatteringColumn && (
            <span className="pr-22 text-[10px] text-primary whitespace-nowrap text-center justify-self-center w-full">
              Scattering
            </span>
          )}
          <div className="flex items-center justify-end gap-2 justify-self-end">
            <HoverTip label="Reset hidden / isolated items">
              <button
                data-no-drag
                onClick={() => resetAllRef.current?.()}
                className="flex items-center justify-center rounded transition-colors"
                style={{
                  width: '18px',
                  height: '18px',
                  color: 'var(--color-secondary-hover)',
                  backgroundColor: 'transparent',
                }}
                onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--color-secondary-light)')}
                onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
                aria-label="Reset hidden / isolated items"
              >
                <RefreshIcon size="0.8rem" />
              </button>
            </HoverTip>
            <div data-no-drag>
              <CardButton
                icon={<CloseIcon />}
                title="Close"
                onClick={(e) => {
                  e.stopPropagation();
                  onClose();
                }}
                variant="close"
              />
            </div>
          </div>
        </div>
      ) : (
      <div
        className="flex items-center justify-between px-3 flex-shrink-0 min-w-0"
        style={{
          height: `${HEADER_HEIGHT}px`,
          borderBottom: '1px solid var(--color-secondary-light)',
          cursor: 'grab',
          userSelect: 'none',
          backgroundColor: 'var(--background)',
        }}
        onMouseDown={handleDragStart}
      >
        <div className="flex items-center gap-1.5 min-w-0">
          <span className="text-sm font-semibold text-foreground shrink-0">Object Explorer</span>
          {autoDetected && canEdit && (
            <Badge variant="primary" title="Auto-selected from a layer named 'Acoustics'">
              <Info size={10} strokeWidth={3} />
            </Badge>
          )}
          {reassignButton}
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <HoverTip label="Reset hidden / isolated items">
            <button
              data-no-drag
              onClick={() => resetAllRef.current?.()}
              className="flex items-center justify-center rounded transition-colors"
              style={{
                width: '18px',
                height: '18px',
                color: 'var(--color-secondary-hover)',
                backgroundColor: 'transparent',
              }}
              onMouseEnter={(e) => (e.currentTarget.style.backgroundColor = 'var(--color-secondary-light)')}
              onMouseLeave={(e) => (e.currentTarget.style.backgroundColor = 'transparent')}
              aria-label="Reset hidden / isolated items"
            >
              <RefreshIcon size="0.8rem" />
            </button>
          </HoverTip>
          <div data-no-drag>
            <CardButton
              icon={<CloseIcon />}
              title="Close"
              onClick={(e) => {
                e.stopPropagation();
                onClose();
              }}
              variant="close"
            />
          </div>
        </div>
      </div>
      )}

      {/* Share view: how to locate an object from the 3D view */}
      {!canEdit && (
        <p
          className="flex-shrink-0 text-[10px] leading-snug"
          style={{
            padding: `4px ${OBJECT_EXPLORER_ROW_PADDING_PX}px 0`,
            color: 'var(--color-secondary-hover)',
          }}
        >
          {SHARE_VIEW.OBJECT_EXPLORER_HINT}
        </p>
      )}

      {/* Content */}
      <div
        style={{
          padding: `0 ${OBJECT_EXPLORER_ROW_PADDING_PX}px ${CONTENT_PADDING}px`,
        }}
      >
        <ObjectExplorer
          resetAllRef={resetAllRef}
          maxTreeHeight={Math.max(minHeight - HEADER_HEIGHT - CONTENT_PADDING * 2, size.height - HEADER_HEIGHT - CONTENT_PADDING * 2)}
        />
      </div>

      {/* Resize handle */}
      <div
        style={{
          position: 'absolute',
          bottom: 0,
          right: 0,
          width: '18px',
          height: '18px',
          cursor: 'nwse-resize',
          display: 'flex',
          alignItems: 'flex-end',
          justifyContent: 'flex-end',
          padding: '3px',
        }}
        onMouseDown={handleResizeStart}
      >
        <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
          <path d="M9 1L1 9M9 5L5 9" stroke="var(--color-secondary-hover)" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </div>

      {restoreDialog}
    </div>
  );
}
