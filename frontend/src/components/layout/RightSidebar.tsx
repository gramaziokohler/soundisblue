'use client';

/** Resizable right sidebar hosting the acoustics and listeners sections, rendered as floating bubbles in Simple mode. */

import { useState, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { UI_RIGHT_SIDEBAR, UI_SIDEBAR_RESIZE, UI_SIDEBAR_TOGGLE, SCENE_BOTTOM_BAR } from '@/utils/constants';
import { readCssPx, clampToViewportWidth } from '@/utils/scale';
import { buildSidebarEdgeNotchClipPath } from '@/utils/sidebarEdgeNotch';
import { useRightSidebarStore } from '@/store';
import { OptionalHoverTip } from '@/components/ui/HoverTip';
import { useSidebarResize } from '@/hooks/useSidebarResize';
import { useVerticalResize } from '@/hooks/useVerticalResize';
import { useViewportScale } from '@/hooks/useViewportScale';
import { AcousticsSection } from '@/components/layout/sidebar/AcousticsSection';
import { ListenersSection } from '@/components/layout/sidebar/ListenersSection';
import type { ReceiverData, GridListenerData, ListenerExpandRequest } from '@/types/receiver';
import type { ImpulseResponseMetadata, AuralizationConfig } from '@/types/audio';
import type { SelectedGeometry, AcousticMaterial } from '@/types/materials';
import type { MeshGeometry, EntityData, SoundEvent } from '@/types';
import type { SimulationConfig, AcousticSimulationMode } from '@/types/acoustics';
import type { AudioRenderingMode } from '@/components/audio/AudioRenderingModeSelector';
import type { UIMode } from '@/types/sceneWorkflow';

/**
 * RightSidebar Component
 *
 * Fixed sidebar on the right side of the screen.
 * Contains AcousticsSection (top 65%) and ListenersSection (bottom 35%).
 * Toggled via a floating button on the mid-right edge of the screen.
 *
 * In Simple mode (`uiMode="simple"`) the sidebar chrome disappears and both
 * sections render as floating bubbles. The element tree is kept identical
 * (only conditional slots change) so the two sections never remount: their
 * simulation polling and auralization effects survive a mode switch.
 */

interface RightSidebarProps {
  /** `simple` = bubble presentation, `expert` = classic sidebar. */
  uiMode?: UIMode;
  /** Fired during resize drag so parent can sync layout-sensitive children. */
  onWidthChange?: (width: number) => void;

  // === AcousticsSection props ===
  onSelectIRFromLibrary: (irMetadata: ImpulseResponseMetadata) => Promise<void>;
  onClearIR: () => void;
  selectedIRId: string | null;
  auralizationConfig: AuralizationConfig;
  audioRenderingMode?: AudioRenderingMode;
  onAudioRenderingModeChange?: (mode: AudioRenderingMode) => void;
  modelEntities?: EntityData[];
  modelType?: '3dm' | 'obj' | 'ifc' | null;
  geometryData?: MeshGeometry | null;
  selectedGeometry?: SelectedGeometry | null;
  onSelectGeometry?: (selection: SelectedGeometry | null) => void;
  onHoverGeometry?: (selection: SelectedGeometry | null) => void;
  onAssignMaterial?: (selection: SelectedGeometry, material: AcousticMaterial | null) => void;
  modelFile?: File | null;
  speckleData?: { model_id: string; version_id: string; object_id: string; url: string; auth_token?: string } | null;
  soundscapeData?: SoundEvent[] | null;
  onIRImported?: () => void;
  irRefreshTrigger?: number;
  simulationConfigs?: SimulationConfig[];
  activeSimulationIndex?: number | null;
  onAddSimulationConfig?: (mode: AcousticSimulationMode) => void;
  onRemoveSimulationConfig?: (index: number) => void;
  onUpdateSimulationConfig?: (index: number, updates: Partial<SimulationConfig>) => void;
  onSetActiveSimulation?: (index: number | null) => void;
  onUpdateSimulationName?: (index: number, name: string) => void;
  onIRHover?: (sourceId: string | null, receiverId: string | null) => void;
  /** Power a single listener on / off (listener card power button). */
  onGoToReceiver?: (receiverId: string) => void;
  fpsExitTrigger?: number;
  isFPSModeActive?: boolean;
  forcedActiveGroupId?: string | null;
  onIRGainChange?: (index: number, gainDb: number) => void;
  onIRNormalizeChange?: (index: number, enabled: boolean) => void;

  // === ListenersSection props ===
  receivers: ReceiverData[];
  gridListeners: GridListenerData[];
  onAddReceiver: (type: string) => void;
  onDeleteReceiver: (id: string) => void;
  onUpdateReceiverName: (id: string, name: string) => void;
  onUpdateReceiverPosition: (id: string, position: [number, number, number]) => void;
  onToggleReceiverHiddenForSimulation: (id: string) => void;
  onAddGridListener: () => void;
  onDeleteGridListener: (id: string) => void;
  onComputeBounds: (objectIds: string[]) => { min: [number, number, number]; max: [number, number, number] } | null;
  /** Powered grid listener (points shown), or null. */
  activeGridListenerId: string | null;
  onToggleGridListenerPower: (id: string) => void;
  onExitFPS?: () => void;
  /** Powered single listener (FPS view), or null. */
  poweredListenerId?: string | null;
  listenerExpandRequest?: ListenerExpandRequest | null;
}

export function RightSidebar({
  uiMode = 'expert',
  onWidthChange,
  // Acoustics
  onSelectIRFromLibrary,
  onClearIR,
  selectedIRId,
  auralizationConfig,
  audioRenderingMode,
  onAudioRenderingModeChange,
  modelEntities,
  modelType,
  geometryData,
  selectedGeometry,
  onSelectGeometry,
  onHoverGeometry,
  onAssignMaterial,
  modelFile,
  speckleData,
  soundscapeData,
  onIRImported,
  irRefreshTrigger,
  simulationConfigs,
  activeSimulationIndex,
  onAddSimulationConfig,
  onRemoveSimulationConfig,
  onUpdateSimulationConfig,
  onSetActiveSimulation,
  onUpdateSimulationName,
  onIRHover,
  onGoToReceiver,
  fpsExitTrigger,
  isFPSModeActive,
  forcedActiveGroupId,
  onIRGainChange,
  onIRNormalizeChange,
  // Listeners
  receivers,
  gridListeners,
  onAddReceiver,
  onDeleteReceiver,
  onUpdateReceiverName,
  onUpdateReceiverPosition,
  onToggleReceiverHiddenForSimulation,
  onAddGridListener,
  onDeleteGridListener,
  onComputeBounds,
  activeGridListenerId,
  onToggleGridListenerPower,
  onExitFPS,
  poweredListenerId,
  listenerExpandRequest,
}: RightSidebarProps) {
  const { isExpanded, requestExpand, requestCollapse, simulationAreaRatio, setSimulationAreaRatio, convolutionHintNonce } = useRightSidebarStore();
  const [isHandleHovered, setIsHandleHovered] = useState(false);
  const [isSplitHandleHovered, setIsSplitHandleHovered] = useState(false);

  // Transient hint flashed on the collapsed expand handle when "Play all" starts
  // while a completed acoustic card is applied (see AcousticsSection). Auto-hides
  // after HINT_DURATION, and immediately when the sidebar is expanded.
  const [showConvolutionHint, setShowConvolutionHint] = useState(false);
  useEffect(() => {
    if (convolutionHintNonce === 0) return;
    setShowConvolutionHint(true);
    const timer = setTimeout(() => setShowConvolutionHint(false), UI_SIDEBAR_TOGGLE.HINT_DURATION);
    return () => clearTimeout(timer);
  }, [convolutionHintNonce]);
  useEffect(() => {
    if (isExpanded) setShowConvolutionHint(false);
  }, [isExpanded]);

  const handleWidthChange = useCallback((w: number) => {
    onWidthChange?.(w);
    useRightSidebarStore.getState().setSidebarWidth(w);
  }, [onWidthChange]);

  // Sidebar width — fixed CSS px per resolution band (`--sidebar-*-width` in
  // globals.css), not a fraction of the viewport. Re-read when the viewport
  // crosses a breakpoint; overflowing the window is still clamped.
  const scale = useViewportScale();
  const sidebarMinWidth = readCssPx('--sidebar-min-width', UI_SIDEBAR_RESIZE.RIGHT_MIN_WIDTH);
  const sidebarMaxWidth = clampToViewportWidth(
    readCssPx('--sidebar-max-width', UI_SIDEBAR_RESIZE.RIGHT_MAX_WIDTH),
    sidebarMinWidth,
  );
  const sidebarDefaultWidth = clampToViewportWidth(
    readCssPx('--sidebar-default-width', UI_SIDEBAR_RESIZE.RIGHT_DEFAULT_WIDTH),
    sidebarMinWidth,
  );

  const { width: sidebarWidth, isResizing, handleMouseDown: handleResizeMouseDown } = useSidebarResize({
    initialWidth: sidebarDefaultWidth,
    minWidth: sidebarMinWidth,
    maxWidth: sidebarMaxWidth,
    direction: 'left',
    onWidthChange: handleWidthChange,
  });

  // Report the initial width once so overlays (scene control buttons) align
  // with the expanded panel before the first resize drag. Mirrors Sidebar.tsx.
  const reportedInitialWidthRef = useRef(false);
  useLayoutEffect(() => {
    if (reportedInitialWidthRef.current) return;
    reportedInitialWidthRef.current = true;
    handleWidthChange(sidebarWidth);
  }, [sidebarWidth, handleWidthChange]);

  const {
    ratio: acousticsRatio,
    isResizing: isSplitResizing,
    handleMouseDown: handleSplitResizeMouseDown,
  } = useVerticalResize({
    initialRatio: simulationAreaRatio,
    minRatio: UI_SIDEBAR_RESIZE.RIGHT_SPLIT_MIN_RATIO,
    maxRatio: UI_SIDEBAR_RESIZE.RIGHT_SPLIT_MAX_RATIO,
    onRatioChange: setSimulationAreaRatio,
  });

  const listenersRatio = 1 - acousticsRatio;

  const bubbles = uiMode === 'simple';

  // Toggle handle geometry (mirrored from Sidebar.tsx) — the button always
  // sits a fixed margin to the left of the sidebar's edge, in both states
  // (never flush on top of it). When expanded, the sidebar's own edge gets
  // a smooth inward notch near the button (see sidebarEdgeNotch.ts) instead
  // of a hard straight border.
  const toggleEdgeDist = isExpanded ? sidebarWidth - UI_SIDEBAR_TOGGLE.MARGIN * 1.5 : 0;
  const toggleCenterDist = toggleEdgeDist + UI_SIDEBAR_TOGGLE.MARGIN + UI_SIDEBAR_TOGGLE.DIAMETER / 2;
  const sidebarEdgeClipPath = isExpanded
    ? buildSidebarEdgeNotchClipPath(
        sidebarWidth,
        scale.viewport.height - SCENE_BOTTOM_BAR.HEIGHT,
        'left',
        scale.viewport.height / 2,
        UI_SIDEBAR_TOGGLE.NOTCH_HEIGHT,
        UI_SIDEBAR_TOGGLE.NOTCH_DEPTH,
      )
    : undefined;

  return (
    <>
      {/* Toggle handle — a soft circular button offset from the sidebar edge */}
      {!bubbles && (<div
        className="group"
        style={{
          position: 'fixed',
          right: `${toggleCenterDist}px`,
          top: '50%',
          transform: 'translate(50%, -50%)',
          zIndex: 15,
          transition: 'right 300ms ease-in-out',
        }}
      >
        {/* Collapsed: the "Acoustics" label beside the handle names it, so no tip then. */}
        <OptionalHoverTip label={isExpanded ? 'Collapse panel' : undefined}>
          <button
            onClick={() => isExpanded ? requestCollapse() : requestExpand()}
            aria-label={isExpanded ? 'Collapse panel' : 'Acoustics'}
            style={{ width: `${UI_SIDEBAR_TOGGLE.DIAMETER}px`, height: `${UI_SIDEBAR_TOGGLE.DIAMETER}px` }}
            className={`sidebar-toggle-handle backdrop-blur-lg backdrop-saturate-150 ${!isExpanded ? 'sidebar-toggle-handle--bounce' : 'sidebar-toggle-handle--expanded'}`}
          >
            <svg width={UI_SIDEBAR_TOGGLE.ICON_WIDTH} height={UI_SIDEBAR_TOGGLE.ICON_HEIGHT} viewBox="0 0 10 16" fill="none" xmlns="http://www.w3.org/2000/svg">
              {isExpanded ? (
                <path d="M3 3L8 8L3 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              ) : (
                <path d="M7 3L2 8L7 13" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              )}
            </svg>
          </button>
        </OptionalHoverTip>
        {!isExpanded && (
          <span
            style={{ right: `calc(100% + ${UI_SIDEBAR_TOGGLE.LABEL_OFFSET}px)`, top: '50%', transform: 'translateY(-50%)' }}
            className={`sidebar-toggle-label backdrop-blur-lg backdrop-saturate-150 absolute transition-opacity select-none pointer-events-none ${showConvolutionHint ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}
          >
            {showConvolutionHint ? UI_SIDEBAR_TOGGLE.CONVOLUTION_HINT : 'Acoustics'}
          </span>
        )}
      </div>)}

      <aside
        // No data-sidebar in bubble mode: the docked DAW measures sidebars by this attribute.
        data-sidebar={bubbles ? undefined : 'right'}
        // Bubble mode: `display: contents` — no box and no stacking context, so the
        // bubbles' fixed positioning and the headings' difference blend reach the viewer.
        className={bubbles ? undefined : 'fixed top-0 right-0 flex flex-col transition-all duration-300 ease-in-out'}
        style={bubbles
          ? { display: 'contents' }
          : {
              // Stops above the full-width scene bottom bar.
              height: 'calc(var(--ui-dvh) - var(--scene-bottom-bar-height))',
              width: isExpanded ? `${sidebarWidth}px` : '0px',
              opacity: isExpanded ? 1 : 0,
              zIndex: 10,
              userSelect: (isResizing || isSplitResizing) ? 'none' : undefined,
            }}
      >
        {/* clip-path lives on the blur layer itself, not the <aside> — a
            clip-path on an ancestor of a backdrop-filter element breaks the
            backdrop blur in Chromium, so the notch shape must be applied
            directly to the element that carries the blur. */}
        {!bubbles && (
          <div
            className="sidebar-glass backdrop-blur-lg backdrop-saturate-150"
            style={{ clipPath: sidebarEdgeClipPath }}
            aria-hidden="true"
          />
        )}
        <div className={bubbles ? undefined : 'relative z-[1] flex flex-col flex-1 min-h-0 min-w-0 overflow-hidden'}>
        {/* Resize handle — left edge */}
        {isExpanded && !bubbles && (
          <div
            onMouseDown={handleResizeMouseDown}
            onMouseEnter={() => setIsHandleHovered(true)}
            onMouseLeave={() => setIsHandleHovered(false)}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: `${UI_SIDEBAR_RESIZE.HANDLE_HIT_AREA}px`,
              height: '100%',
              cursor: 'col-resize',
              zIndex: 20,
              display: 'flex',
              alignItems: 'stretch',
              justifyContent: 'flex-start',
            }}
          >
            <div
              style={{
                width: `${UI_SIDEBAR_RESIZE.HANDLE_WIDTH}px`,
                height: '100%',
                backgroundColor: (isHandleHovered || isResizing) ? 'var(--color-primary)' : 'transparent',
                transition: 'background-color 150ms ease',
                borderRadius: '2px',
              }}
            />
          </div>
        )}

        {/* ===== Acoustics Section (top, resizable) ===== */}
        <div
          className={bubbles ? undefined : 'overflow-y-auto'}
          style={bubbles ? undefined : { flexGrow: acousticsRatio, flexBasis: 0, minHeight: 0, padding: `${UI_RIGHT_SIDEBAR.PADDING}px`, paddingBottom: '0.5rem' }}
        >
          <AcousticsSection
            presentation={bubbles ? 'bubbles' : 'section'}
            onSelectIRFromLibrary={onSelectIRFromLibrary}
            onClearIR={onClearIR}
            selectedIRId={selectedIRId}
            auralizationConfig={auralizationConfig}
            audioRenderingMode={audioRenderingMode}
            onAudioRenderingModeChange={onAudioRenderingModeChange}
            modelEntities={modelEntities}
            modelType={modelType}
            geometryData={geometryData}
            selectedGeometry={selectedGeometry}
            onSelectGeometry={onSelectGeometry}
            onHoverGeometry={onHoverGeometry}
            onAssignMaterial={onAssignMaterial}
            modelFile={modelFile}
            speckleData={speckleData}
            soundscapeData={soundscapeData}
            onIRImported={onIRImported}
            irRefreshTrigger={irRefreshTrigger}
            simulationConfigs={simulationConfigs}
            activeSimulationIndex={activeSimulationIndex}
            onIRHover={onIRHover}
            onAddSimulationConfig={onAddSimulationConfig}
            onRemoveSimulationConfig={onRemoveSimulationConfig}
            onUpdateSimulationConfig={onUpdateSimulationConfig}
            onSetActiveSimulation={onSetActiveSimulation}
            onUpdateSimulationName={onUpdateSimulationName}
            onGoToReceiver={onGoToReceiver}
            fpsExitTrigger={fpsExitTrigger}
            isFPSModeActive={isFPSModeActive}
            forcedActiveGroupId={forcedActiveGroupId}
            onIRGainChange={onIRGainChange}
            onIRNormalizeChange={onIRNormalizeChange}
          />
        </div>

        {/* Vertical resize handle — split between Acoustics (top) and Listeners (bottom) */}
        {!bubbles && (<div
          onMouseDown={handleSplitResizeMouseDown}
          onMouseEnter={() => setIsSplitHandleHovered(true)}
          onMouseLeave={() => setIsSplitHandleHovered(false)}
          style={{
            flexShrink: 0,
            height: `${UI_SIDEBAR_RESIZE.HANDLE_HIT_AREA}px`,
            width: '100%',
            cursor: 'row-resize',
            zIndex: 20,
            display: 'flex',
            alignItems: 'stretch',
            justifyContent: 'center',
          }}
        >
          <div
            style={{
              height: `${UI_SIDEBAR_RESIZE.HANDLE_WIDTH}px`,
              width: '100%',
              backgroundColor: (isSplitHandleHovered || isSplitResizing) ? 'var(--color-primary)' : 'var(--color-secondary-light)',
              transition: 'background-color 150ms ease',
              borderRadius: '2px',
            }}
          />
        </div>)}

        {/* ===== Listeners Section (bottom, resizable) ===== */}
        <div
          className={bubbles ? undefined : 'overflow-y-auto'}
          style={bubbles ? undefined : { flexGrow: listenersRatio, flexBasis: 0, minHeight: 0, padding: `${UI_RIGHT_SIDEBAR.PADDING}px`, paddingTop: '0.5rem' }}
        >
          <ListenersSection
            presentation={bubbles ? 'bubbles' : 'section'}
            receivers={receivers}
            gridListeners={gridListeners}
            onAddReceiver={onAddReceiver}
            onDeleteReceiver={onDeleteReceiver}
            onUpdateReceiverName={onUpdateReceiverName}
            onUpdateReceiverPosition={onUpdateReceiverPosition}
            onGoToReceiver={onGoToReceiver ?? (() => {})}
            onToggleReceiverHiddenForSimulation={onToggleReceiverHiddenForSimulation}
            onAddGridListener={onAddGridListener}
            onDeleteGridListener={onDeleteGridListener}
            onComputeBounds={onComputeBounds}
            poweredListenerId={poweredListenerId ?? null}
            activeGridListenerId={activeGridListenerId}
            onToggleGridListenerPower={onToggleGridListenerPower}
            onExitFPS={onExitFPS}
            isFPSModeActive={isFPSModeActive}
            listenerExpandRequest={listenerExpandRequest}
          />
        </div>
        </div>
      </aside>
    </>
  );
}
