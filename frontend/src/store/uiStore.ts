/**
 * UI Store
 *
 * Holds page-level UI state from page.tsx that doesn't belong to any domain
 * store: active load tab, IR selection, bounding box toggles,
 * audio rendering mode, Speckle viewer flags, global model identity, and
 * sidebar expand states.
 *
 * Navigation / display choices are not undoable — only the global simulation
 * parameters are (see uiPartialize).
 *
 * Added persist middleware (localStorage) so panel tabs, view toggles,
 * and display preferences survive a page refresh. skipHydration + manual
 * rehydrate() prevent Next.js SSR mismatches.
 */

import { create } from 'zustand';
import { devtools, persist, createJSONStorage } from 'zustand/middleware';
import { temporal } from 'zundo';
import { UNDO_HISTORY_LIMIT, undoEquality, type RegisterTemporalStoreOptions } from './undoRedoRegistry';
import type { LoadTab, RenderStyle } from '@/types';
import type { AudioRenderingMode } from '@/components/audio/AudioRenderingModeSelector';
import {
  DEFAULT_SPEED_OF_SOUND,
  DEFAULT_LISTENER_ORIENTATION,
} from '@/utils/constants';
import { applyColorTheme, type ColorThemePreference } from '@/utils/color-theme';
import type { ColorScaleId } from '@/types/colorScale';
import {
  DEFAULT_ACCENT_COLOR_HEX,
  DEFAULT_HEATMAP_COLOR_SCALE,
  LEGACY_GROUND_GRID_COLOR_HEX,
  SIMPLE_MODE,
  RT_METER,
  SIMULATION_MESH_SETTINGS_DEFAULTS,
  STORAGE_KEYS,
} from '@/utils/constants';
import type { UIMode } from '@/types/sceneWorkflow';
import type { SpeckleUploadProgress } from '@/types/speckle-models';
import type { SimulationMeshSettings } from '@/types/simulationPreflight';
import type { RtTarget } from '@/types/acoustics';

/** One-shot request for the expert left sidebar to jump to a wizard step/card. */
interface SidebarNavCommand {
  seq: number;
  step: 0 | 1 | 2;
  contextIndex: number | null;
  usageIndex: number | null;
}

/** Settings the Advanced Settings panel can be opened directly on. */
/** Which surface focused a sound: the 3D scene (sphere / linked object), the DAW, or a sound card. */
type SoundFocusSource = 'scene' | 'daw' | 'card';

/** The focused sound — see `UIStoreState.soundFocus`. */
interface SoundFocus {
  /** Original sound card index (`soundConfigs` index). */
  index: number;
  source: SoundFocusSource;
  /** Explicit "reveal" (e.g. scene right-click → show sound): open the sound's scene panel /
   *  sidebar even when closed. Plain clicks only update surfaces already open. */
  reveal: boolean;
  /** A single linked entity of the sound to single out (a DAW clip linked to one of the
   *  sound's several entities): the entity tint covers only it instead of all of them. */
  entityNodeId?: string;
  /** Bumped on every focus, so the same index re-applies. */
  version: number;
}

/** The focused listener — see `UIStoreState.listenerFocus`. */
interface ListenerFocus {
  /** Receiver id, or grid listener point id (`${gridId}-${index}`). */
  id: string;
  /** Bumped on every focus, so the same listener re-applies. */
  version: number;
}

export type AdvancedSettingsFocusTarget = 'tts-language' | 'text-to-audio' | 'workspaces';

export interface UIStoreState {
  // ── Load tab ──────────────────────────────────────────────────────────────
  activeLoadTab: LoadTab;
  setActiveLoadTab: (tab: LoadTab) => void;

  // ── IR library ────────────────────────────────────────────────────────────
  selectedIRId: string | null;
  selectedIRMetadata: any | null;
  irRefreshTrigger: number;
  setSelectedIRId: (id: string | null) => void;
  setSelectedIRMetadata: (meta: any | null) => void;
  triggerIRRefresh: () => void;

  // ── Bounding box ──────────────────────────────────────────────────────────
  showBoundingBox: boolean;
  refreshBoundingBoxTrigger: number;

  // ── Room scale ────────────────────────────────────────────────────────────
  roomScale: { x: number; y: number; z: number };
  setRoomScale: (scale: { x: number; y: number; z: number }) => void;

  // ── Audio rendering mode ──────────────────────────────────────────────────
  audioRenderingMode: AudioRenderingMode;
  setAudioRenderingMode: (mode: AudioRenderingMode) => void;

  // ── Speckle viewer ────────────────────────────────────────────────────────
  speckleModelUrl: string | undefined;
  setSpeckleModelUrl: (url: string | undefined) => void;

  // ── Global model ──────────────────────────────────────────────────────────
  globalModelFile: File | null;
  globalSpeckleData: any | null;
  isUploadingGlobalModel: boolean;
  setGlobalModelFile: (file: File | null) => void;
  setGlobalSpeckleData: (data: any | null) => void;
  setIsUploadingGlobalModel: (uploading: boolean) => void;
  /** Live stage/% of the in-flight model upload (null when idle). Transient. */
  globalModelUploadProgress: SpeckleUploadProgress | null;
  setGlobalModelUploadProgress: (progress: SpeckleUploadProgress | null) => void;

  // ── Soundscape persistence ────────────────────────────────────────────────
  isSavingSoundscape: boolean;
  setIsSavingSoundscape: (saving: boolean) => void;
  /** Currently loaded/saved local "No-model" project (null on the fresh Home
   *  stage). Its presence enables auto-save and the Home button. */
  homeProject: { modelId: string; name: string } | null;
  setHomeProject: (project: { modelId: string; name: string } | null) => void;

  // ── Sidebar ───────────────────────────────────────────────────────────────
  isLeftSidebarExpanded: boolean;
  setIsLeftSidebarExpanded: (expanded: boolean) => void;
  /** Transient command to force the mounted Sidebar expanded/collapsed (seq bump). */
  leftSidebarExpandCommand: { seq: number; expanded: boolean } | null;
  setLeftSidebarExpandCommand: (expanded: boolean) => void;

  // ── Speckle bounds (updated by SpeckleScene callback) ─────────────────────
  speckleBounds: { min: [number, number, number]; max: [number, number, number] } | null;
  setSpeckleBounds: (bounds: { min: [number, number, number]; max: [number, number, number] } | null) => void;

  // ── IR hover (source-receiver pair hovered in IR library) ─────────────────
  hoveredIRSourceReceiver: { sourceId: string; receiverId: string } | null;
  setHoveredIRSourceReceiver: (pair: { sourceId: string; receiverId: string } | null) => void;

  // ── Gradient map (acoustic metric overlay on grid listener surface) ────────
  activeGradientMap: GradientMapState | null;
  setActiveGradientMap: (state: GradientMapState | null) => void;
  /** Clear the gradient map only if `ownerId` drew it (undefined = a simulation result's map). */
  clearGradientMap: (ownerId?: string) => void;
  /** Per result card, the grid listeners its run mapped (their points' IRs render on demand). Not persisted. */
  onDemandGrids: Record<string, string[]>;
  setOnDemandGrids: (configId: string, gridIds: string[]) => void;

  // ── Scene helpers ─────────────────────────────────────────────────────────
  showAxesHelper: boolean;
  setShowAxesHelper: (show: boolean) => void;

  // ── Ground grid ───────────────────────────────────────────────────────────
  showGroundGrid: boolean;
  setShowGroundGrid: (v: boolean) => void;
  groundGridSpacing: number;
  setGroundGridSpacing: (v: number) => void;
  groundGridColor: string;
  setGroundGridColor: (v: string) => void;
  /** Axis names + numeric tick labels on the ground grid. */
  showGroundGridLabels: boolean;
  setShowGroundGridLabels: (v: boolean) => void;

  // ── Viewer display toggles ────────────────────────────────────────────────
  showLabelSprites: boolean;
  setShowLabelSprites: (v: boolean) => void;
  showHoveringHighlight: boolean;
  setShowHoveringHighlight: (v: boolean) => void;
  showSoundSpheres: boolean;
  setShowSoundSpheres: (v: boolean) => void;
  /** Highlight sound spheres (and modulate their light) in realtime while they play. */
  showPlayingHighlight: boolean;
  setShowPlayingHighlight: (v: boolean) => void;
  showSceneListeners: boolean;
  setShowSceneListeners: (v: boolean) => void;
  /** Draw the dashed-arrow scenario parcours in the 3D viewer (scenario card footer toggle) */
  showScenarioParcours: boolean;
  setShowScenarioParcours: (v: boolean) => void;
  /** Viewport render style (Rendered / Ghosted / Arctic / Wireframe) — bottom-bar dropdown */
  renderStyle: RenderStyle;
  setRenderStyle: (style: RenderStyle) => void;

  // ── Panel toggles ──────────────────────────────────────────────────────────
  showAdvancedSettings: boolean;
  setShowAdvancedSettings: (v: boolean) => void;
  /** Transient request to open the settings panel focused on a specific setting.
   *  `seq` bumps on every call so a repeated click re-triggers. Not persisted. */
  advancedSettingsFocus: { target: AdvancedSettingsFocusTarget; seq: number } | null;
  openAdvancedSettingsAt: (target: AdvancedSettingsFocusTarget) => void;

  // ── Spectrogram display (replaces amplitude waveform in WaveSurfer components)
  showSpectrograms: boolean;
  setShowSpectrograms: (v: boolean) => void;

  // ── Waveform height (px) for WaveSurfer players — resizable by user
  waveformHeight: number;
  setWaveformHeight: (v: number) => void;

  // ── Global acoustic simulation ────────────────────────────────────────────
  globalSoundSpeed: number;
  setGlobalSoundSpeed: (v: number) => void;
  /** Simulation mesh preparation (weld / merge / two-sided) for every engine. */
  simulationMeshSettings: SimulationMeshSettings;
  setSimulationMeshSettings: (patch: Partial<SimulationMeshSettings>) => void;

  // ── Listener orientation (FPS look-at offset from receiver; survives refresh) ─
  listenerOrientation: { x: number; y: number; z: number };
  setListenerOrientation: (orientation: { x: number; y: number; z: number }) => void;

  // ── Sound card interactions (sidebar → scene) ─────────────────────────────
  /** Index of the currently expanded sound card (set by SoundGenerationSection). */
  expandedSoundCardIndex: number | null;
  setExpandedSoundCardIndex: (index: number | null) => void;
  /** Sound id currently open in the Foley FX editor. Not persisted (model-bound). */
  soundEditorSoundId: string | null;
  setSoundEditorSoundId: (id: string | null) => void;
  /** Keyboard-shortcuts popover open (bottom bar button or `?`). Not persisted. */
  shortcutsOpen: boolean;
  setShortcutsOpen: (open: boolean) => void;
  /** Bottom-bar performance meter (edit mode only). Persisted display preference, not undoable. */
  showPerformanceMeter: boolean;
  togglePerformanceMeter: () => void;
  /** Expanded meter panel; stays open until closed with its own button (persisted). */
  performancePanelOpen: boolean;
  setPerformancePanelOpen: (open: boolean) => void;
  /** Range the bottom-bar reverberation meter treats as on target (s). A view preference, persisted, not scene data. */
  rtTarget: RtTarget;
  setRtTarget: (target: RtTarget) => void;
  /** Decoded-IR cache budget in MB; null = Auto (sized from device RAM). Persisted. */
  irCacheBudgetMB: number | null;
  setIRCacheBudgetMB: (mb: number | null) => void;
  /** Show / hide sound spheres and listeners together (bottom bar button or `S`) — drives the same flags as Settings → Display. */
  toggleSoundsAndListenersVisible: () => void;
  /** Incremented each time the user double-clicks a sound card to zoom to its sphere. */
  zoomToSoundCardTrigger: { index: number; version: number } | null;
  triggerZoomToSoundCard: (index: number) => void;
  /** Card whose sound sphere should highlight while hovered (e.g. a DAW track/clip). Not persisted. */
  hoveredSoundCardIndex: number | null;
  setHoveredSoundCardIndex: (index: number | null) => void;
  /**
   * The focused sound (original card index), shared by the 3D sphere, the DAW track and the
   * sound card: each surface writes it on click and the others follow (highlight / expand /
   * scroll) when they are open. `source` tells readers who wrote it (a reader never re-scrolls
   * its own click); a new `version` re-applies the same index. Not persisted.
   */
  soundFocus: SoundFocus | null;
  focusSound: (index: number, source: SoundFocusSource, reveal?: boolean, entityNodeId?: string) => void;
  clearSoundFocus: () => void;
  /**
   * The last listener (receiver / grid point) clicked in the 3D scene. An expanded simulation
   * card scrolls its IR list to that listener's group. Not persisted.
   */
  listenerFocus: ListenerFocus | null;
  focusListener: (id: string) => void;
  /** Active parent (usage or context) index filtering the Sounds section. Null = no filter. */
  activeSoundParentIndex: number | null;
  setActiveSoundParentIndex: (index: number | null) => void;
  /** True while the Sounds step is active — allows showing unparented sounds when no parent was set. */
  isInSoundsStep: boolean;
  setIsInSoundsStep: (v: boolean) => void;

  // ── Autosave ────────────────────────────────────────────────────────────
  enableAutoSave: boolean;
  setEnableAutoSave: (v: boolean) => void;

  // ── One-time hints (synced per user via user-preferences-sync) ─────────
  seenHints: string[];
  setSeenHints: (ids: string[]) => void;
  markHintSeen: (id: string) => void;

  // ── Sidebar wizard step (survives refresh) ─────────────────────────────────
  sidebarWizardStep: 0 | 1 | 2;
  setSidebarWizardStep: (step: 0 | 1 | 2) => void;

  // ── Programmatic sounds-step navigation (from sim cards, NOT persisted) ──────
  /** Incremented to tell the left sidebar to expand and navigate to the Sounds step. */
  soundsNavTrigger: number;
  triggerSoundsNav: () => void;

  // ── Panel visibility toggles (survive refresh) ──────────────────────────────
  showTimeline: boolean;
  setShowTimeline: (v: boolean) => void;
  showObjectExplorer: boolean;
  setShowObjectExplorer: (v: boolean) => void;
  /** Transient: bumped by `requestFloatingPanelsCollapse` — tells every floating
   * pop-up that keeps its open state locally (Simple-mode bubble panels, the DAW
   * auto-open latch) to reduce itself. NOT persisted. */
  floatingPanelsCollapseNonce: number;
  requestFloatingPanelsCollapse: () => void;

  // ── View mode (survives refresh) ────────────────────────────────────────────
  viewMode: 'default' | 'acoustic' | 'dark';
  setViewMode: (mode: 'default' | 'acoustic' | 'dark') => void;

  // ── UI color theme (independent of Speckle Sounds/Default/Acoustics viewmode)
  colorTheme: ColorThemePreference;
  setColorTheme: (theme: ColorThemePreference) => void;

  // ── Heatmap colour scale (survives refresh): the grid heatmap and the PFFDTD SPL / level maps
  heatmapColorScale: ColorScaleId;
  setHeatmapColorScale: (scale: ColorScaleId) => void;

  // ── Floating panel positions & sizes (survive refresh) ──────────────────────
  objectExplorerPanel: { x: number; y: number; width: number; height: number } | null;
  setObjectExplorerPanel: (state: { x: number; y: number; width: number; height: number } | null) => void;
  /** Pinned IR preview panel: last position and size (survive refresh); the height applies to IRs
   *  with `channels` channels only. */
  irPreviewPanel: { x: number; y: number; width?: number; height?: number; channels?: number } | null;
  setIrPreviewPanel: (layout: { x: number; y: number; width?: number; height?: number; channels?: number } | null) => void;
  irPreviewMode: 'impulse' | 'decay' | 'frequency';
  setIrPreviewMode: (mode: 'impulse' | 'decay' | 'frequency') => void;
  /** IR previews show the metrics table expanded into its per-band rows. */
  irPreviewBandsExpanded: boolean;
  setIrPreviewBandsExpanded: (expanded: boolean) => void;
  /** Which IR list currently owns the open pinned panel (transient, not persisted). */
  irPreviewOwnerId: string | null;
  setIrPreviewOwnerId: (id: string | null) => void;
  /** Bottom-docked DAW height in px (survives refresh). `autoFit` = the dock
   * sizes itself to the number of tracks present; it flips to `false` the first
   * time the user drags the top edge, after which the height is fully manual. */
  timelineDock: { height: number; autoFit: boolean };
  setTimelineDock: (state: Partial<{ height: number; autoFit: boolean }>) => void;
  /** The user's manual DAW zoom (horizontal px/sec, vertical track height). `null` on an
   * axis = never touched → the dock auto-fits it each time it opens. Kept in the store
   * (not the dock) so it survives collapsing/expanding the timeline; NOT persisted
   * across refresh (zoom is model/duration-bound). */
  timelineView: { pxPerSecond: number | null; trackHeight: number | null };
  setTimelineView: (patch: Partial<{ pxPerSecond: number | null; trackHeight: number | null }>) => void;
  /** DAW loop region (ms). Kept in the store (not the dock) so it survives collapsing the
   * timeline and keeps looping playback while collapsed; only the user removes it.
   * NOT persisted across refresh. */
  timelineLoop: { startMs: number; endMs: number } | null;
  setTimelineLoop: (region: { startMs: number; endMs: number } | null) => void;

  // ── Simulation cards expanded tab (survives refresh) ────────────────────────
  expandedSimulationTabIndex: number | null;
  setExpandedSimulationTabIndex: (index: number | null) => void;

  // ── Acoustic layer selection mode (NOT persisted — model-bound) ──────────────
  acousticLayerSelectionMode: boolean;
  setAcousticLayerSelectionMode: (v: boolean) => void;

  // ── UI mode: Simple (bubbles) vs Expert (sidebars) — survives refresh ────────
  uiMode: UIMode;
  setUIMode: (mode: UIMode) => void;
  /** Transient: tells a mounted expert Sidebar to navigate (NOT persisted). */
  sidebarNavCommand: SidebarNavCommand | null;
  navigateSidebar: (cmd: Omit<SidebarNavCommand, 'seq'>) => void;
  /** Transient: px the docked DAW currently occupies at the bottom (published by SpeckleScene). */
  dawDockBottomSpace: number;
  setDawDockBottomSpace: (px: number) => void;
  /** Transient: bubble counts of the Simple-mode right columns (they share one vertical budget). */
  bubbleColumnCounts: { acoustics: number; listeners: number };
  setBubbleColumnCount: (column: 'acoustics' | 'listeners', count: number) => void;
  /** Transient: the Home stage "load a model" dialog (Speckle browser + upload) is open. */
  showLoadModelPanel: boolean;
  setShowLoadModelPanel: (open: boolean | ((open: boolean) => boolean)) => void;
}

/** A card single number the gradient map can show (keys of `AcousticParameters`), or a grid heatmap's level / G / T20. */
type GradientMetric = 't30' | 'edt' | 'c50' | 'c80' | 'd50' | 'sti' | 'spl' | 'g' | 't20';
/** The gradient metrics a simulation result card offers (IR single numbers). */
export type SimulationGradientMetric = Exclude<GradientMetric, 'spl' | 'g' | 't20'>;

export interface GradientMapState {
  metric: GradientMetric;
  /** Who drew the map (a grid heatmap: GRID_HEATMAP.MAP_OWNER_PREFIX + card id): only its owner clears it. Absent = a simulation result. */
  ownerId?: string;
  /** Grid point positions with their scalar metric value */
  pointValues: Array<{ position: [number, number, number]; value: number }>;
  /** Bounding box of the grid listener surface */
  boundingBox: { min: [number, number, number]; max: [number, number, number] };
  /** Optional user-defined color range — overrides auto min/max from pointValues */
  range?: { min: number; max: number };
}

// ─── Undo ─────────────────────────────────────────────────────────────────────
// Almost everything here is navigation / display state and is NOT undoable.
// The exceptions are the global acoustic-simulation parameters, which change
// simulation output exactly like a card setting does.
export const uiPartialize = (state: UIStoreState) => ({
  globalSoundSpeed: state.globalSoundSpeed,
  simulationMeshSettings: state.simulationMeshSettings,
});

export const uiUndo: RegisterTemporalStoreOptions<UIStoreState, ReturnType<typeof uiPartialize>> = {
  partialize: uiPartialize,
};

export const useUIStore = create<UIStoreState>()(
  persist(
    temporal(
    devtools(
      (set) => ({
      // ── Load tab ────────────────────────────────────────────────────────
      activeLoadTab: 'upload',
      setActiveLoadTab: (tab) => set({ activeLoadTab: tab }, false, 'ui/setActiveLoadTab'),

      // ── IR library ──────────────────────────────────────────────────────
      selectedIRId: null,
      selectedIRMetadata: null,
      irRefreshTrigger: 0,
      setSelectedIRId: (id) => set({ selectedIRId: id }, false, 'ui/setSelectedIRId'),
      setSelectedIRMetadata: (meta) => set({ selectedIRMetadata: meta }, false, 'ui/setSelectedIRMetadata'),
      triggerIRRefresh: () =>
        set((s) => ({ irRefreshTrigger: s.irRefreshTrigger + 1 }), false, 'ui/triggerIRRefresh'),

      // ── Bounding box ────────────────────────────────────────────────────
      showBoundingBox: false,
      refreshBoundingBoxTrigger: 0,

      // ── Room scale ──────────────────────────────────────────────────────
      roomScale: { x: 1, y: 1, z: 1 },
      setRoomScale: (scale) => set({ roomScale: scale }, false, 'ui/setRoomScale'),

      // ── Audio rendering mode ────────────────────────────────────────────
      audioRenderingMode: 'anechoic',
      setAudioRenderingMode: (mode) =>
        set({ audioRenderingMode: mode }, false, 'ui/setAudioRenderingMode'),

      // ── Speckle viewer ──────────────────────────────────────────────────
      speckleModelUrl: undefined,
      setSpeckleModelUrl: (url) => set({ speckleModelUrl: url }, false, 'ui/setSpeckleModelUrl'),

      // ── Global model ────────────────────────────────────────────────────
      globalModelFile: null,
      globalSpeckleData: null,
      isUploadingGlobalModel: false,
      setGlobalModelFile: (file) => set({ globalModelFile: file }, false, 'ui/setGlobalModelFile'),
      setGlobalSpeckleData: (data) =>
        set({ globalSpeckleData: data }, false, 'ui/setGlobalSpeckleData'),
      setIsUploadingGlobalModel: (uploading) =>
        set({ isUploadingGlobalModel: uploading }, false, 'ui/setIsUploadingGlobalModel'),
      globalModelUploadProgress: null,
      setGlobalModelUploadProgress: (progress) =>
        set({ globalModelUploadProgress: progress }, false, 'ui/setGlobalModelUploadProgress'),

      // ── Soundscape persistence ───────────────────────────────────────────
      isSavingSoundscape: false,
      setIsSavingSoundscape: (saving) =>
        set({ isSavingSoundscape: saving }, false, 'ui/setIsSavingSoundscape'),
      homeProject: null,
      setHomeProject: (project) =>
        set({ homeProject: project }, false, 'ui/setHomeProject'),

      // ── Sidebar ─────────────────────────────────────────────────────────
      isLeftSidebarExpanded: true,
      setIsLeftSidebarExpanded: (expanded) =>
        set({ isLeftSidebarExpanded: expanded }, false, 'ui/setIsLeftSidebarExpanded'),
      leftSidebarExpandCommand: null,
      setLeftSidebarExpandCommand: (expanded) =>
        set(
          (s) => ({
            leftSidebarExpandCommand: { seq: (s.leftSidebarExpandCommand?.seq ?? 0) + 1, expanded },
          }),
          false,
          'ui/setLeftSidebarExpandCommand',
        ),

      // ── Speckle bounds ───────────────────────────────────────────────────
      speckleBounds: null,
      setSpeckleBounds: (bounds) => set({ speckleBounds: bounds }, false, 'ui/setSpeckleBounds'),

      // ── IR hover ─────────────────────────────────────────────────────────
      hoveredIRSourceReceiver: null,
      setHoveredIRSourceReceiver: (pair) =>
        set({ hoveredIRSourceReceiver: pair }, false, 'ui/setHoveredIRSourceReceiver'),

      // ── Gradient map ─────────────────────────────────────────────────────
      activeGradientMap: null,
      onDemandGrids: {},
      setOnDemandGrids: (configId, gridIds) =>
        set((s) => {
          const current = s.onDemandGrids[configId] ?? [];
          if (current.length === gridIds.length && current.every((g, i) => g === gridIds[i])) return {};
          const { [configId]: _dropped, ...rest } = s.onDemandGrids;
          return { onDemandGrids: gridIds.length ? { ...rest, [configId]: gridIds } : rest };
        }, false, 'ui/setOnDemandGrids'),
      setActiveGradientMap: (state) => set({ activeGradientMap: state }, false, 'ui/setActiveGradientMap'),
      clearGradientMap: (ownerId) =>
        set((s) => (s.activeGradientMap && s.activeGradientMap.ownerId === ownerId ? { activeGradientMap: null } : {}),
          false, 'ui/clearGradientMap'),

      // ── Scene helpers ────────────────────────────────────────────────────
      showAxesHelper: false,
      setShowAxesHelper: (show) => set({ showAxesHelper: show }, false, 'ui/setShowAxesHelper'),

      // ── Ground grid ──────────────────────────────────────────────────────
      showGroundGrid: false,
      setShowGroundGrid: (v) => set({ showGroundGrid: v }, false, 'ui/setShowGroundGrid'),
      groundGridSpacing: 2,
      setGroundGridSpacing: (v) => set({ groundGridSpacing: v }, false, 'ui/setGroundGridSpacing'),
      // Primary brand blue (DEFAULT_ACCENT_COLOR_HEX mirrors `--color-primary`). A literal
      // hex is required because the `<input type="color">` picker needs a value.
      groundGridColor: DEFAULT_ACCENT_COLOR_HEX,
      setGroundGridColor: (v) => set({ groundGridColor: v }, false, 'ui/setGroundGridColor'),
      showGroundGridLabels: true,
      setShowGroundGridLabels: (v) => set({ showGroundGridLabels: v }, false, 'ui/setShowGroundGridLabels'),

      // ── Viewer display toggles ───────────────────────────────────────────
      showLabelSprites: true,
      setShowLabelSprites: (v) => set({ showLabelSprites: v }, false, 'ui/setShowLabelSprites'),
      showHoveringHighlight: true,
      setShowHoveringHighlight: (v) => set({ showHoveringHighlight: v }, false, 'ui/setShowHoveringHighlight'),
      showSoundSpheres: true,
      setShowSoundSpheres: (v) => set({ showSoundSpheres: v }, false, 'ui/setShowSoundSpheres'),
      showPlayingHighlight: true,
      setShowPlayingHighlight: (v) => set({ showPlayingHighlight: v }, false, 'ui/setShowPlayingHighlight'),
      showSceneListeners: true,
      setShowSceneListeners: (v) => set({ showSceneListeners: v }, false, 'ui/setShowSceneListeners'),
      showScenarioParcours: false,
      setShowScenarioParcours: (v) => set({ showScenarioParcours: v }, false, 'ui/setShowScenarioParcours'),
      renderStyle: 'rendered' as RenderStyle,
      setRenderStyle: (style) => set({ renderStyle: style }, false, 'ui/setRenderStyle'),

      // ── Panel toggles ────────────────────────────────────────────────────
      showAdvancedSettings: false,
      setShowAdvancedSettings: (v) => set({ showAdvancedSettings: v }, false, 'ui/setShowAdvancedSettings'),
      advancedSettingsFocus: null,
      openAdvancedSettingsAt: (target) =>
        set(
          (s) => ({
            showAdvancedSettings: true,
            advancedSettingsFocus: { target, seq: (s.advancedSettingsFocus?.seq ?? 0) + 1 },
          }),
          false,
          'ui/openAdvancedSettingsAt',
        ),

      showSpectrograms: false,
      setShowSpectrograms: (v) => set({ showSpectrograms: v }, false, 'ui/setShowSpectrograms'),

      waveformHeight: 50,
      setWaveformHeight: (v) => set({ waveformHeight: v }, false, 'ui/setWaveformHeight'),

      // ── Global acoustic simulation ───────────────────────────────────────
      globalSoundSpeed: DEFAULT_SPEED_OF_SOUND,
      setGlobalSoundSpeed: (v) => set({ globalSoundSpeed: v }, false, 'ui/setGlobalSoundSpeed'),
      simulationMeshSettings: { ...SIMULATION_MESH_SETTINGS_DEFAULTS },
      setSimulationMeshSettings: (patch) =>
        set(
          (s) => ({ simulationMeshSettings: { ...s.simulationMeshSettings, ...patch } }),
          false,
          'ui/setSimulationMeshSettings',
        ),
      listenerOrientation: { ...DEFAULT_LISTENER_ORIENTATION },
      setListenerOrientation: (orientation) =>
        set({ listenerOrientation: orientation }, false, 'ui/setListenerOrientation'),

      // ── Sound card interactions ──────────────────────────────────────────────
      expandedSoundCardIndex: null,
      setExpandedSoundCardIndex: (index) =>
        set({ expandedSoundCardIndex: index }, false, 'ui/setExpandedSoundCardIndex'),
      soundEditorSoundId: null,
      setSoundEditorSoundId: (id) =>
        set({ soundEditorSoundId: id }, false, 'ui/setSoundEditorSoundId'),
      shortcutsOpen: false,
      setShortcutsOpen: (open) =>
        set({ shortcutsOpen: open }, false, 'ui/setShortcutsOpen'),
      showPerformanceMeter: false,
      togglePerformanceMeter: () =>
        set((s) => ({ showPerformanceMeter: !s.showPerformanceMeter }), false, 'ui/togglePerformanceMeter'),
      performancePanelOpen: false,
      setPerformancePanelOpen: (open) =>
        set({ performancePanelOpen: open }, false, 'ui/setPerformancePanelOpen'),
      rtTarget: { ...RT_METER.DEFAULT_TARGET_S },
      setRtTarget: (target) => set({ rtTarget: target }, false, 'ui/setRtTarget'),
      irCacheBudgetMB: null,
      setIRCacheBudgetMB: (mb) =>
        set({ irCacheBudgetMB: mb }, false, 'ui/setIRCacheBudgetMB'),
      // Any visible -> hide both; both hidden -> show both.
      toggleSoundsAndListenersVisible: () =>
        set(
          (s) => {
            const next = !(s.showSoundSpheres || s.showSceneListeners);
            return { showSoundSpheres: next, showSceneListeners: next };
          },
          false,
          'ui/toggleSoundsAndListenersVisible',
        ),
      zoomToSoundCardTrigger: null,
      triggerZoomToSoundCard: (index) =>
        set(
          (s) => ({ zoomToSoundCardTrigger: { index, version: (s.zoomToSoundCardTrigger?.version ?? 0) + 1 } }),
          false,
          'ui/triggerZoomToSoundCard',
        ),
      hoveredSoundCardIndex: null,
      setHoveredSoundCardIndex: (index) => set({ hoveredSoundCardIndex: index }, false, 'ui/setHoveredSoundCardIndex'),
      soundFocus: null,
      focusSound: (index, source, reveal = false, entityNodeId) =>
        set(
          (s) => ({ soundFocus: { index, source, reveal, ...(entityNodeId && { entityNodeId }), version: (s.soundFocus?.version ?? 0) + 1 } }),
          false,
          'ui/focusSound',
        ),
      clearSoundFocus: () => set({ soundFocus: null }, false, 'ui/clearSoundFocus'),
      listenerFocus: null,
      focusListener: (id) =>
        set(
          (s) => ({ listenerFocus: { id, version: (s.listenerFocus?.version ?? 0) + 1 } }),
          false,
          'ui/focusListener',
        ),
      activeSoundParentIndex: null,
      setActiveSoundParentIndex: (index) =>
        set(
          { activeSoundParentIndex: index, ...(index !== null ? { isInSoundsStep: true } : {}) },
          false,
          'ui/setActiveSoundParentIndex',
        ),
      isInSoundsStep: false,
      setIsInSoundsStep: (v) => set({ isInSoundsStep: v }, false, 'ui/setIsInSoundsStep'),

      // ── Autosave ───────────────────────────────────────────────────────────
      enableAutoSave: true,
      setEnableAutoSave: (v) => set({ enableAutoSave: v }, false, 'ui/setEnableAutoSave'),

      // ── One-time hints ─────────────────────────────────────────────────────
      seenHints: [],
      setSeenHints: (ids) => set({ seenHints: ids }, false, 'ui/setSeenHints'),
      markHintSeen: (id) => set(
        (s) => (s.seenHints.includes(id) ? s : { seenHints: [...s.seenHints, id] }),
        false,
        'ui/markHintSeen',
      ),

      // ── Sidebar wizard step ─────────────────────────────────────────────────
      sidebarWizardStep: 0 as 0 | 1 | 2,
      setSidebarWizardStep: (step) => set({ sidebarWizardStep: step }, false, 'ui/setSidebarWizardStep'),

      // ── Programmatic sounds-step navigation ─────────────────────────────────
      soundsNavTrigger: 0,
      triggerSoundsNav: () =>
        set((s) => ({ soundsNavTrigger: s.soundsNavTrigger + 1 }), false, 'ui/triggerSoundsNav'),

      // ── Panel visibility toggles ────────────────────────────────────────────
      showTimeline: true,
      setShowTimeline: (v) => set({ showTimeline: v }, false, 'ui/setShowTimeline'),
      showObjectExplorer: false,
      setShowObjectExplorer: (v) => set({ showObjectExplorer: v }, false, 'ui/setShowObjectExplorer'),
      floatingPanelsCollapseNonce: 0,
      requestFloatingPanelsCollapse: () =>
        set(
          (s) => ({ floatingPanelsCollapseNonce: s.floatingPanelsCollapseNonce + 1 }),
          false,
          'ui/requestFloatingPanelsCollapse',
        ),

      // ── View mode ──────────────────────────────────────────────────────────
      viewMode: 'default' as 'default' | 'acoustic' | 'dark',
      setViewMode: (mode) => set({ viewMode: mode }, false, 'ui/setViewMode'),

      // ── UI color theme ─────────────────────────────────────────────────────
      colorTheme: 'system' as ColorThemePreference,
      setColorTheme: (theme) => {
        applyColorTheme(theme);
        set({ colorTheme: theme }, false, 'ui/setColorTheme');
      },

      // ── Heatmap colour scale ───────────────────────────────────────────────
      heatmapColorScale: DEFAULT_HEATMAP_COLOR_SCALE,
      setHeatmapColorScale: (scale) => set({ heatmapColorScale: scale }, false, 'ui/setHeatmapColorScale'),

      // ── Floating panel positions & sizes ───────────────────────────────────
      objectExplorerPanel: null,
      setObjectExplorerPanel: (s) => set({ objectExplorerPanel: s }, false, 'ui/setObjectExplorerPanel'),
      irPreviewPanel: null,
      setIrPreviewPanel: (pos) => set({ irPreviewPanel: pos }, false, 'ui/setIrPreviewPanel'),
      irPreviewMode: 'impulse' as const,
      setIrPreviewMode: (mode) => set({ irPreviewMode: mode }, false, 'ui/setIrPreviewMode'),
      irPreviewBandsExpanded: false,
      setIrPreviewBandsExpanded: (expanded) => set({ irPreviewBandsExpanded: expanded }, false, 'ui/setIrPreviewBandsExpanded'),
      irPreviewOwnerId: null,
      setIrPreviewOwnerId: (id) => set({ irPreviewOwnerId: id }, false, 'ui/setIrPreviewOwnerId'),
      timelineDock: { height: 260, autoFit: true },
      setTimelineDock: (patch) =>
        set((s) => ({ timelineDock: { ...s.timelineDock, ...patch } }), false, 'ui/setTimelineDock'),
      timelineView: { pxPerSecond: null, trackHeight: null },
      setTimelineView: (patch) =>
        set((s) => ({ timelineView: { ...s.timelineView, ...patch } }), false, 'ui/setTimelineView'),
      timelineLoop: null,
      setTimelineLoop: (region) => set({ timelineLoop: region }, false, 'ui/setTimelineLoop'),

      // ── Simulation cards expanded tab ──────────────────────────────────────
      expandedSimulationTabIndex: null,
      setExpandedSimulationTabIndex: (idx) => set({ expandedSimulationTabIndex: idx }, false, 'ui/setExpandedSimulationTabIndex'),

      // ── Acoustic layer selection mode ─────────────────────────────────────
      acousticLayerSelectionMode: false,
      setAcousticLayerSelectionMode: (v) => set({ acousticLayerSelectionMode: v }, false, 'ui/setAcousticLayerSelectionMode'),

      // ── UI mode ───────────────────────────────────────────────────────────
      uiMode: SIMPLE_MODE.DEFAULT_UI_MODE as UIMode,
      setUIMode: (mode) => set({ uiMode: mode }, false, 'ui/setUIMode'),
      sidebarNavCommand: null,
      navigateSidebar: (cmd) =>
        set(
          (s) => ({ sidebarNavCommand: { ...cmd, seq: (s.sidebarNavCommand?.seq ?? 0) + 1 } }),
          false,
          'ui/navigateSidebar',
        ),
      dawDockBottomSpace: 0,
      setDawDockBottomSpace: (px) => set({ dawDockBottomSpace: px }, false, 'ui/setDawDockBottomSpace'),
      bubbleColumnCounts: { acoustics: 0, listeners: 0 },
      setBubbleColumnCount: (column, count) =>
        set(
          (s) => (s.bubbleColumnCounts[column] === count ? {} : { bubbleColumnCounts: { ...s.bubbleColumnCounts, [column]: count } }),
          false,
          'ui/setBubbleColumnCount',
        ),
      showLoadModelPanel: false,
      setShowLoadModelPanel: (open) =>
        set(
          (s) => ({ showLoadModelPanel: typeof open === 'function' ? open(s.showLoadModelPanel) : open }),
          false,
          'ui/setShowLoadModelPanel',
        ),
    }),
    { name: 'uiStore' },
  ),
    { partialize: uiPartialize, equality: undoEquality, limit: UNDO_HISTORY_LIMIT },
    ),
  {
    name: STORAGE_KEYS.UI_STATE,
    storage: createJSONStorage(() => localStorage),
    skipHydration: true,
    // Legacy grid defaults: `#888888` (original grey default) and `''` (follow
    // `--color-primary`). v1 only normalized profiles written at v0, so a v1
    // profile that still held the grey default (e.g. written by HMR after the
    // default changed) kept rendering grey. v2 re-normalizes every pre-v2
    // profile so the grid/title is primary blue unless the user explicitly
    // picked another colour.
    version: 2,
    migrate: (persistedState: unknown, version: number) => {
      const s = (persistedState ?? {}) as Partial<UIStoreState>;
      if (version >= 2) return s as UIStoreState;
      if (s.groundGridColor === undefined || s.groundGridColor === '' || s.groundGridColor === LEGACY_GROUND_GRID_COLOR_HEX) {
        return { ...s, groundGridColor: DEFAULT_ACCENT_COLOR_HEX } as UIStoreState;
      }
      return s as UIStoreState;
    },
    partialize: (state: UIStoreState) => {
      const { globalModelFile, globalSpeckleData, speckleModelUrl, speckleBounds,
        hoveredIRSourceReceiver, activeGradientMap, onDemandGrids, selectedIRId, selectedIRMetadata,
        irRefreshTrigger, refreshBoundingBoxTrigger, roomScale, isUploadingGlobalModel,
        globalModelUploadProgress,
        isSavingSoundscape, zoomToSoundCardTrigger, hoveredSoundCardIndex, soundFocus, listenerFocus,
        activeSoundParentIndex, isInSoundsStep, showBoundingBox,
        acousticLayerSelectionMode, soundsNavTrigger,
        leftSidebarExpandCommand, homeProject, sidebarNavCommand, dawDockBottomSpace, bubbleColumnCounts, showLoadModelPanel,
        // Transient: a settings-shortcut request must not replay after a refresh.
        advancedSettingsFocus,
        // Session-local: manual DAW zoom is duration-bound, so it must not outlive a refresh.
        timelineView, timelineLoop,
        // Model-bound: a card index from a previous model must not decide which
        // scene gizmo attaches after a refresh (the sidebar re-expands card 0).
        expandedSoundCardIndex, soundEditorSoundId, shortcutsOpen,
        // Transient: a collapse request must not replay after a refresh.
        floatingPanelsCollapseNonce,
        // Transient: an open pinned IR preview must not reopen after a refresh.
        irPreviewOwnerId, ...persistable } = state;
      return persistable;
    },
  }),
);

/**
 * True when edits have somewhere to be saved: an opened Speckle model or a
 * saved Homepage project. Only the bare Home page (neither) has no target —
 * autosave is off there and saving goes through "Save → Homepage project".
 */
/** The focused sound's card index, or null. */
export const selectFocusedSoundIndex = (s: UIStoreState): number | null => s.soundFocus?.index ?? null;

export const selectHasSaveTarget = (s: UIStoreState): boolean =>
  !!s.globalSpeckleData || !!s.homeProject;
