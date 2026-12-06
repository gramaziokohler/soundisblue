'use client';

/** Bottom bar of the scene with playback transport, time readout, volume, render style and utility buttons. */

import { BarButton } from '@/components/ui/BarButton';
import { HoverTip } from '@/components/ui/HoverTip';
import { Icon, RefreshIcon } from '@/components/ui/Icon';
import { Spinner } from '@/components/ui/Spinner';
import { NotificationCenter } from '@/components/ui/NotificationCenter';
import { UndoRedoToolbar } from '@/components/ui/UndoRedoToolbar';
import { SceneShortcutsButton } from '@/components/scene/SceneShortcutsButton';
import { PerformanceMeterButton } from '@/components/scene/performance/PerformanceMeterButton';
import { RtMeterButton } from '@/components/scene/RtMeterButton';
import { LowOutputHintPopover } from '@/components/scene/LowOutputHintPopover';
import { SceneVolumeButton } from '@/components/scene/SceneVolumeButton';
import { SceneRenderStyleButton } from '@/components/scene/SceneRenderStyleButton';
import { BugReportButton } from '@/components/scene/BugReportButton';
import { ModelPill } from '@/components/scene/model-version/ModelPill';
import { BetaBadge } from '@/components/scene/BetaBadge';
import { useSceneWorkflowStore, useUIStore, useWorkspaceStore, useTransportTimeStore, useShareViewStore, selectTransportWholeSeconds, selectHasSaveTarget, selectIsReadOnlyWorkspace, selectHasNewerSave } from '@/store';
import { useHomeStageHasWork } from '@/hooks/useHomeStageHasWork';
import { CircleHelp, Headphones } from 'lucide-react';
import { APP_BRAND, MODEL_VERSION_WATCH, SCENE_BOTTOM_BAR, SHARE_VIEW, WORKSPACE_MESSAGES } from '@/utils/constants';
import { useCanEdit } from '@/hooks/useCanEdit';
import { setPreferredPlaybackTarget } from '@/lib/shortcuts/shortcut-targets';
import type { AudioOrchestrator } from '@/lib/audio/AudioOrchestrator';

function formatTime(ms: number): string {
  const totalSec = Math.max(0, ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = Math.floor(totalSec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

const ICON = SCENE_BOTTOM_BAR.ICON_SIZE;

/**
 * `m:ss / m:ss` readout. Subscribes to the playhead store in whole seconds, so
 * it re-renders once per second during playback instead of every frame.
 */
function TransportTimeLabel({ durationMs }: { durationMs: number }) {
  const wholeSeconds = useTransportTimeStore(selectTransportWholeSeconds);
  return (
    <span className="bar-time" aria-live="polite">
      {formatTime(wholeSeconds * 1000)} / {formatTime(durationMs)}
    </span>
  );
}

export interface SceneBottomBarProps {
  isViewerReady: boolean;
  isSandbox: boolean;
  isFirstPersonMode: boolean;

  // History / persistence
  enableAutoSave: boolean;
  isSavingSoundscape: boolean;
  onSaveSoundscape?: () => void;
  /** Shared workspace viewer: reload the owner's last saved soundscape. */
  onLoadLatestSoundscape?: () => void;
  isLoadingLatestSoundscape?: boolean;

  // Playback (center)
  hasTimeline: boolean;
  isPlaying: boolean;
  durationMs: number;
  showTimeline: boolean;
  /** The orchestrator is still arranging the powered scene: play is disabled (pause stays available). */
  isPlayBlocked?: boolean;
  onPlay: () => void;
  onPause: () => void;
  onStop: () => void;
  onToggleTimeline: () => void;

  // View tools
  audioOrchestrator: AudioOrchestrator | null;
  onResetZoom: () => void;
  onRefreshScene: () => void;
  showUpdateBadge: boolean;
  /** Waiting for the new model version to be loadable before the page reloads. */
  isPreparingUpdate?: boolean;
  showObjectExplorer: boolean;
  onToggleExplorer: () => void;
  showLoadModelPanel: boolean;
  onToggleLoadModel: () => void;
  /** Upload a file as a new version of the open model (model pill menu). */
  onUploadNewVersion?: (file: File) => void;
  /** Open the "Send scenes to another model" dialog (model pill menu). */
  onSendScenes?: () => void;

  // System
  showAdvancedSettings: boolean;
  onToggleSettings: () => void;
}

/**
 * SceneBottomBar Component
 *
 * Full-width frosted control strip docked to the bottom edge. Groups every
 * scene-level control by intent:
 *   left   — app: report a bug (Detailed mode), home + "beta" superscript, undo/redo, save (shown
 *            greyed with a "view only" hint in someone else's workspace)
 *   center — playback of the selected scene: play/pause, stop, time, timeline,
 *            plus snap / zoom / export while the DAW is expanded (portaled by DAWDock);
 *            a low-output hint pops above it when playback is too quiet
 *   right  — view: Simple / Detailed interface toggle (Detailed mode only — always
 *            available in Settings → Display), volume, show/hide sounds & listeners,
 *            render style dropdown, reset view, refresh (not in the share view), Object Explorer, then the model
 *            pill (open model / no-model soundscape → versions, upload, switch) or load model;
 *            then help & system: shortcuts, notifications, settings (share view:
 *            a "Tour" button that shows / hides the tutorial, blue while shown)
 * The docked DAW opens above it; sidebars stop at its top edge. In Simple mode
 * the bug report button floats above the bar's left end instead.
 *
 * Usage:
 * ```tsx
 * <SceneBottomBar isViewerReady={ready} ... />
 * ```
 */
export function SceneBottomBar(props: SceneBottomBarProps) {
  const {
    isViewerReady, isSandbox, isFirstPersonMode,
    enableAutoSave, isSavingSoundscape, onSaveSoundscape, onLoadLatestSoundscape, isLoadingLatestSoundscape = false,
    hasTimeline, isPlaying, durationMs, showTimeline, isPlayBlocked = false,
    onPlay, onPause, onStop, onToggleTimeline,
    audioOrchestrator, onResetZoom, onRefreshScene, showUpdateBadge, isPreparingUpdate = false,
    showObjectExplorer, onToggleExplorer, showLoadModelPanel, onToggleLoadModel, onUploadNewVersion, onSendScenes,
    showAdvancedSettings, onToggleSettings,
  } = props;
  const isExpert = useUIStore((s) => s.uiMode === 'expert');
  const switchUIMode = useSceneWorkflowStore((s) => s.switchUIMode);
  const soundsAndListenersVisible = useUIStore((s) => s.showSoundSpheres || s.showSceneListeners);
  const toggleSoundsAndListeners = useUIStore((s) => s.toggleSoundsAndListenersVisible);
  // Bare Home page (no model, no saved project) never autosaves — flag edits.
  const hasSaveTarget = useUIStore(selectHasSaveTarget);
  // A no-model soundscape (Home project) shows the model pill instead of "Load model".
  const hasHomeProject = useUIStore((s) => !!s.homeProject);
  const homeStageHasWork = useHomeStageHasWork();
  const showUnsavedHint = !hasSaveTarget && homeStageHasWork;
  // Someone else's workspace: only the owner saves, so autosave is off and the
  // Save button is shown disabled (the user's own autosave preference is kept).
  const isReadOnly = useWorkspaceStore(selectIsReadOnlyWorkspace);
  // The owner saved since this soundscape was loaded (heartbeat revision moved on).
  const hasNewerSave = useWorkspaceStore(selectHasNewerSave);
  // Public share view: a player only — no app navigation, history, model or settings.
  const canEdit = useCanEdit();
  const isApplyingIRs = useTransportTimeStore((s) => s.isApplyingIRs);
  const irSwapProgress = useTransportTimeStore((s) => s.irSwapProgress);
  const sceneLoadProgress = useTransportTimeStore((s) => s.sceneLoadProgress);
  const isExporting = useTransportTimeStore((s) => s.isExporting);
  const playDisabled = isPlayBlocked && !isPlaying;
  // Share view: "Tour" shows / hides the coach-mark tour (resuming at its step);
  // active (blue) while the tour is on screen.
  const tutorialActive = useShareViewStore((s) => s.tutorialActive);
  const requestTutorialToggle = useShareViewStore((s) => s.requestTutorialToggle);

  return (
    <div
      className="scene-bottom-bar backdrop-blur-lg backdrop-saturate-150 pointer-events-auto"
      style={{ zIndex: SCENE_BOTTOM_BAR.Z_INDEX, display: 'grid', gridTemplateColumns: '1fr auto 1fr' }}
      role="toolbar"
      aria-label="Scene controls"
    >
      {/* ── Left: app, mode, history ── */}
      <div className="scene-bottom-bar__group" style={{ justifySelf: canEdit ? 'start' : 'stretch' }}>
        {!canEdit ? (
          // Share view: the wordmark only — the app home is behind a login.
          <>
            <span className="scene-bottom-bar__brand scene-bottom-bar__brand--static">
              {APP_BRAND}
            </span>
            <BetaBadge />
            <HoverTip label={SHARE_VIEW.HEADPHONES_HINT_TITLE}>
              <span className="bar-headphones-hint" role="note">
                <span className="bar-headphones-hint__icon" aria-hidden="true">
                  <Headphones size={ICON} strokeWidth={2.25} />
                  <span className="bar-headphones-hint__note">♪</span>
                  <span className="bar-headphones-hint__note bar-headphones-hint__note--late">♫</span>
                </span>
                {SHARE_VIEW.HEADPHONES_HINT}
              </span>
            </HoverTip>
          </>
        ) : (
        <>
        {isExpert ? (
          <>
            <BugReportButton variant="bar" />
            <div className="scene-bottom-bar__sep" />
          </>
        ) : (
          <BugReportButton variant="floating" />
        )}
        <HoverTip label="Home">
          <button
            type="button"
            className="scene-bottom-bar__brand"
            onClick={() => { window.location.href = window.location.origin; }}
          >
            {APP_BRAND}
          </button>
        </HoverTip>
        <BetaBadge />
        <div className="scene-bottom-bar__sep" />
        <UndoRedoToolbar />
        {isViewerReady && onSaveSoundscape && (!enableAutoSave || isReadOnly) && (
          <BarButton
            onClick={onSaveSoundscape}
            disabled={isReadOnly}
            active={isSavingSoundscape && !isReadOnly}
            title={isReadOnly ? WORKSPACE_MESSAGES.VIEW_ONLY_SAVE_TITLE : isSavingSoundscape ? 'Saving…' : 'Save progress'}
            label={isSavingSoundscape && !isReadOnly ? 'Saving…' : 'Save'}
            icon={
              <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
                <polyline points="17 21 17 13 7 13 7 21" />
                <polyline points="7 3 7 8 15 8" />
              </svg>
            }
          />
        )}
        {isViewerReady && onLoadLatestSoundscape && isReadOnly && (
          <BarButton
            onClick={onLoadLatestSoundscape}
            disabled={isLoadingLatestSoundscape}
            active={hasNewerSave}
            dot={hasNewerSave}
            title={hasNewerSave ? WORKSPACE_MESSAGES.LOAD_LATEST_NEWER_TITLE : WORKSPACE_MESSAGES.LOAD_LATEST_TITLE}
            label={isLoadingLatestSoundscape ? WORKSPACE_MESSAGES.LOAD_LATEST_LOADING_LABEL : WORKSPACE_MESSAGES.LOAD_LATEST_LABEL}
            icon={
              <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <polyline points="23 4 23 10 17 10" />
                <polyline points="1 20 1 14 7 14" />
                <path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15" />
              </svg>
            }
          />
        )}
        {isViewerReady && onSaveSoundscape && isReadOnly && (
          <span className="bar-unsaved" role="status">{WORKSPACE_MESSAGES.VIEW_ONLY_HINT}</span>
        )}
        {isViewerReady && showUnsavedHint && (
          <span className="bar-unsaved" role="status">progress not saved</span>
        )}
        </>
        )}
      </div>

      {/* ── Center: playback ── */}
      <div className="scene-bottom-bar__group" style={{ position: 'relative' }}>
        {isViewerReady && hasTimeline && (
          <>
            {/* The expanded DAW dock portals its snap / zoom / export controls here.
                Absolutely placed just before the play button and growing leftward,
                so it never widens the centred playback group (the play button stays
                put on expand) and never runs into the crowded right-hand group. */}
            {showTimeline && (
              <div
                id={SCENE_BOTTOM_BAR.DAW_CONTROLS_SLOT_ID}
                className="scene-bottom-bar__group"
                style={{ position: 'absolute', right: '100%', top: 0, bottom: 0, justifyContent: 'flex-end', paddingRight: SCENE_BOTTOM_BAR.GROUP_GAP }}
              />
            )}
            {/* Share view: no "Hard to hear?" helper — its fixes are edits. */}
            {canEdit && (
              <LowOutputHintPopover
                audioOrchestrator={audioOrchestrator}
                isPlaying={isPlaying}
                timelineOpen={showTimeline}
                onOpenTimeline={onToggleTimeline}
              />
            )}
            <HoverTip
              shortcut={playDisabled ? undefined : 'PLAY_PAUSE'}
              label={playDisabled ? SCENE_BOTTOM_BAR.PLAY_ORCHESTRATING_TITLE : isPlaying ? 'Pause' : 'Play the scene'}
            >
              <button
                id={SCENE_BOTTOM_BAR.PLAY_BUTTON_ID}
                type="button"
                className="bar-play"
                // aria-disabled (not disabled) so the hover tip still explains why; onPlay ignores the click.
                aria-disabled={playDisabled}
                onClick={() => {
                  // The scene transport is the timeline: Space follows it from now on.
                  setPreferredPlaybackTarget('timeline');
                  if (isPlaying) onPause(); else onPlay();
                }}
                aria-label={isPlaying ? 'Pause' : 'Play'}
                aria-keyshortcuts="Space"
              >
                {isPlaying ? (
                  <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <rect x="6" y="5" width="4" height="14" rx="1" />
                    <rect x="14" y="5" width="4" height="14" rx="1" />
                  </svg>
                ) : (
                  <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" />
                  </svg>
                )}
              </button>
            </HoverTip>
            <BarButton
              onClick={onStop}
              title="Stop"
              shortcut="STOP"
              icon={
                <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  <rect x="6" y="6" width="12" height="12" rx="1.5" />
                </svg>
              }
            />
            <TransportTimeLabel durationMs={durationMs} />
            <BarButton
              onClick={onToggleTimeline}
              active={showTimeline}
              title={showTimeline ? 'Hide timeline' : 'Show timeline'}
              label="Timeline"
              icon={
                <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                  <path d="M3 6h10M7 12h14M3 18h8" />
                </svg>
              }
            />
            {/* Absolutely placed after "Timeline" so the centred playback group never shifts.
                "Loading sounds" while a scene switch loads its new sounds (the timeline waits);
                otherwise "Applying acoustics" while a simulation / listener switch prepares its
                IRs (the previous ones keep playing), only when that takes > IR_SWAP.SPINNER_DELAY_MS. */}
            {isExporting ? (
              <HoverTip label={SCENE_BOTTOM_BAR.EXPORTING_TITLE}>
                <span
                  className="bar-busy"
                  role="status"
                  style={{ position: 'absolute', left: '100%', top: 0, bottom: 0, paddingLeft: SCENE_BOTTOM_BAR.GROUP_GAP }}
                >
                  <Spinner size={12} />
                  {SCENE_BOTTOM_BAR.EXPORTING_LABEL}
                </span>
              </HoverTip>
            ) : (sceneLoadProgress || isApplyingIRs) && (() => {
              const progress = sceneLoadProgress ?? irSwapProgress;
              return (
                <HoverTip label={sceneLoadProgress ? SCENE_BOTTOM_BAR.LOADING_SOUNDS_TITLE : SCENE_BOTTOM_BAR.APPLYING_IRS_TITLE}>
                  <span
                    className="bar-busy"
                    role="status"
                    style={{ position: 'absolute', left: '100%', top: 0, bottom: 0, paddingLeft: SCENE_BOTTOM_BAR.GROUP_GAP }}
                  >
                    <Spinner size={12} />
                    {sceneLoadProgress ? SCENE_BOTTOM_BAR.LOADING_SOUNDS_LABEL : SCENE_BOTTOM_BAR.APPLYING_IRS_LABEL}
                    {progress && progress.total > 0 && (
                      <span className="tabular-nums">{` ${progress.loaded}/${progress.total}`}</span>
                    )}
                  </span>
                </HoverTip>
              );
            })()}
          </>
        )}
      </div>

      {/* ── Right: view tools, then help & system ── */}
      <div className="scene-bottom-bar__group" style={{ justifySelf: 'end' }}>
        {/* Level-of-detail toggle lives in Settings → Display; mirrored here only in Detailed mode. */}
        {isExpert && canEdit && (
          <HoverTip label="User interface level of detail">
            <div className="bar-mode-toggle" role="group" aria-label="User interface level of detail">
              {(['simple', 'expert'] as const).map((mode) => {
                const selected = (mode === 'expert') === isExpert;
                return (
                  <button
                    key={mode}
                    type="button"
                    className="bar-mode-toggle__btn"
                    data-active={selected}
                    aria-pressed={selected}
                    onClick={() => { if (!selected) switchUIMode(mode); }}
                  >
                    {mode === 'simple' ? 'Simple' : 'Detailed'}
                  </button>
                );
              })}
            </div>
          </HoverTip>
        )}
        {isViewerReady && (
          <>
            <SceneVolumeButton audioOrchestrator={audioOrchestrator} />
            <BarButton
              onClick={toggleSoundsAndListeners}
              active={soundsAndListenersVisible}
              shortcut="TOGGLE_SOUNDS_LISTENERS"
              title={soundsAndListenersVisible ? 'Hide sounds & listeners' : 'Show sounds & listeners'}
              icon={
                <Icon>
                  {soundsAndListenersVisible ? (
                    <>
                      <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                      <circle cx="12" cy="12" r="3" />
                    </>
                  ) : (
                    <>
                      <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                      <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                      <line x1="1" y1="1" x2="23" y2="23" />
                    </>
                  )}
                </Icon>
              }
            />
            <SceneRenderStyleButton />
            <BarButton
              onClick={onResetZoom}
              title="Reset camera view"
              icon={
                <Icon>
                  <path d="M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3" />
                  <circle cx="12" cy="12" r="3" />
                </Icon>
              }
            />
            {canEdit && (
              <BarButton
                onClick={onRefreshScene}
                title={
                  isPreparingUpdate
                    ? MODEL_VERSION_WATCH.PREPARING_TITLE
                    : showUpdateBadge ? 'New model version available — refresh scene' : 'Refresh scene'
                }
                disabled={isPreparingUpdate}
                warning={showUpdateBadge}
                dot={showUpdateBadge}
                icon={<RefreshIcon size="0.8rem" />}
              />
            )}
            {/* The share view keeps the Object Explorer (read-only), never Load model. */}
            {isSandbox && !hasHomeProject ? (canEdit && (
              <BarButton
                id="load-speckle-model-button"
                onClick={onToggleLoadModel}
                active={showLoadModelPanel}
                primary
                title="Load a Speckle model"
                label="Load model"
                icon={
                  <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                    <polyline points="17 8 12 3 7 8" />
                    <line x1="12" y1="3" x2="12" y2="15" />
                  </svg>
                }
              />
            )) : isSandbox ? null : (
              <BarButton
                id={SCENE_BOTTOM_BAR.OBJECT_EXPLORER_BUTTON_ID}
                onClick={onToggleExplorer}
                active={showObjectExplorer}
                title={showObjectExplorer ? 'Close Object Explorer' : 'Open Object Explorer — model layers and objects'}
                icon={
                  <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 5h8M7 5v14h4M7 12h4" />
                    <rect x="13" y="3" width="8" height="4" rx="1" />
                    <rect x="13" y="10" width="8" height="4" rx="1" />
                    <rect x="13" y="17" width="8" height="4" rx="1" />
                  </svg>
                }
              />
            )}
            {/* Loaded model / no-model soundscape name → versions, upload, switch model */}
            {canEdit && (!isSandbox || hasHomeProject) && (
              <ModelPill
                onOpenModelBrowser={() => { if (!showLoadModelPanel) onToggleLoadModel(); }}
                onUploadNewVersion={(file) => onUploadNewVersion?.(file)}
                onSendScenes={() => onSendScenes?.()}
              />
            )}
            {/* Separates the system buttons, which the share view does not have. */}
            {canEdit && <div className="scene-bottom-bar__sep" />}
          </>
        )}
        {!canEdit && (
          <BarButton
            id={SHARE_VIEW.TOUR_BUTTON_ID}
            onClick={requestTutorialToggle}
            active={tutorialActive}
            title={tutorialActive ? SHARE_VIEW.HIDE_TUTORIAL_TITLE : SHARE_VIEW.REPLAY_TUTORIAL_TITLE}
            label={SHARE_VIEW.REPLAY_TUTORIAL_LABEL}
            icon={<CircleHelp size={ICON} strokeWidth={2} aria-hidden="true" />}
          />
        )}
        {/* Stores plus the activated card's run results, fetched through the public share URL in the share view. */}
        <RtMeterButton />
        {canEdit && (
        <>
        <PerformanceMeterButton />
        <SceneShortcutsButton isFirstPersonMode={isFirstPersonMode} />
        <NotificationCenter />
        <BarButton
          onClick={onToggleSettings}
          active={showAdvancedSettings}
          title={showAdvancedSettings ? 'Close settings' : 'Settings'}
          icon={
            <svg width={ICON} height={ICON} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" />
            </svg>
          }
        />
        </>
        )}
      </div>
    </div>
  );
}
