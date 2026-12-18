/** Single source of truth for frontend constants: API base URL, UI tokens, and settings for audio, scene and simulation. */

import type { RenderStyle } from '@/types/speckle-scene';
import type { ColorScaleId } from '@/types/colorScale';
import type { FoleySoundDetail, SceneLiveliness } from '@/types/analysis';
import type { ClipVariationMode } from '@/types/audio';
import type { ProjectBusyReason } from '@/types/project';
import { OLD_MODEL_QUERY_PARAM, PROJECT_QUERY_PARAM } from '@/utils/routes';

// ============================================================================
// API Configuration
// ============================================================================

/**
 * Dynamically determine the API base URL based on the current hostname.
 * This allows the app to work both locally and when accessed from network devices.
 *
 * Logic:
 * - If NEXT_PUBLIC_API_BASE_URL is set in .env.local, use it (for manual override)
 * - Otherwise, detect the current hostname:
 *   - localhost/127.0.0.1 → http://localhost:8000 (local dev, cross-port)
 *   - Anything else (production behind the nginx origin) → '' so every request
 *     is SAME-ORIGIN (/api, /static, /soundscapes are reverse-proxied to the
 *     FastAPI backend by nginx) — no CORS, no cookie friction.
 */
function getApiBaseUrl(): string {
  // If explicitly set in environment, use that
  if (process.env.NEXT_PUBLIC_API_BASE_URL) {
    return process.env.NEXT_PUBLIC_API_BASE_URL;
  }

  // Server-side rendering: default to localhost
  if (typeof window === 'undefined') {
    return 'http://localhost:8000';
  }

  // Client-side: detect from window.location
  const hostname = window.location.hostname;

  // Local access (localhost, 127.0.0.1, or [::1])
  if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]') {
    return 'http://localhost:8000';
  }

  // Production / non-local access: same origin. nginx routes /api, /static and
  // /soundscapes to the backend, so empty base URL keeps everything same-origin.
  return '';
}

export const API_BASE_URL = getApiBaseUrl();

// ============================================================================
// UI Design System - Unified Color Palette
// ============================================================================
// All colors are defined in globals.css as CSS custom properties.
// Use Tailwind classes (bg-primary, text-primary, etc.) in components.
// Use 'var(--color-*)' strings for inline style props.
// Use getCssColorHex('--color-*') for Three.js numeric hex values.

// ============================================================================
// Dark Mode (Sound Source Lighting)
// ============================================================================
// When dark mode is enabled, all scene lights are turned off and sound sources
// become the only light sources using electric blue point lights.

export const DARK_MODE = {
  // Point light parameters for sound spheres
  POINT_LIGHT_INTENSITY: 100.0,
  POINT_LIGHT_DISTANCE: 50,
  POINT_LIGHT_DECAY: 2,

  // Entity-linked sound point light
  ENTITY_LIGHT_INTENSITY: 10.0,
  ENTITY_LIGHT_DISTANCE: 50,

  // Entity-linked Speckle object surface material — max emissive so tone mapping blooms it
  ENTITY_EMISSIVE_INTENSITY: 8.0,

  // Shadow configuration for point lights
  SHADOW_MAP_SIZE: 512,       // per-face resolution of the cube shadow map
  SHADOW_CAMERA_NEAR: 0.1,   // near plane of the shadow frustum
  SHADOW_BIAS: -0.005,        // reduces shadow acne on angled surfaces
  /** Extra normal offset sampling — the main cure for cube-shadow banding
   *  (stripes) on grazed surfaces from point lights. */
  SHADOW_NORMAL_BIAS: 0.05,

  // ---------------------------------------------------------------------------
  // Realtime playing reactivity (root-cause lag fix + highlight feature)
  // ---------------------------------------------------------------------------
  /**
   * Maximum number of sound point lights allowed to cast shadows. A shadow-
   * casting PointLight renders the scene 6× into a cube map, so this is the
   * dominant GPU cost with many sources. Default 0 = shadows off entirely
   * (shadow maps were the main source of blotchy/streaked shading with several
   * overlapping lights). Raise to 1–2 to re-enable.
   */
  MAX_SHADOW_CASTING_LIGHTS: 0,
  /**
   * Hard cap on simultaneously VISIBLE sound point lights. Three includes every
   * visible light in every standard material's shader; beyond this the fragment
   * uniform budget can be exceeded on modest GPUs (shader link failure → objects
   * render unlit/black). Lights beyond the cap (furthest from the camera) are
   * hidden each frame. Raise only if you know the GPU can take it.
   */
  MAX_ACTIVE_LIGHTS: 12,
  /** Idempotent enforcement safety-net interval (ms). Full passes are skipped
   *  unless the visibility/selection/link signature actually changed. */
  ENFORCEMENT_INTERVAL_MS: 300,
  /** Light intensity multipliers around the light's base value while playing.
   *  level 0 → MIN, level 1 → MAX. Idle lights are restored to base (1.0). */
  PLAYING_LIGHT_MIN_FACTOR: 0.25,
  PLAYING_LIGHT_MAX_FACTOR: 1.8,
  /** Sound-sphere scale pulse amplitude while playing (0 = no pulse). */
  PLAYING_SPHERE_PULSE: 0.22,
  /** Skip the viewer redraw for a playing-visuals tick when no playing level moved
   *  more than this (0–1). Every redraw restarts the viewer's progressive AO, so
   *  redundant redraws keep the full pipeline running during playback. */
  PLAYING_VISUALS_RENDER_EPSILON: 0.01,

  // ---------------------------------------------------------------------------
  // Large linked objects (surface point sources)
  // ---------------------------------------------------------------------------
  /** Linked objects whose AABB max dimension exceeds this (metres) are treated
   *  as surface point sources: a dome glued to the surface instead of a sphere,
   *  a local patch instead of a whole-object tint, light, surface gumball.
   *  0: every linked object with geometry shows its sounds as surface domes. */
  LARGE_ENTITY_THRESHOLD_M: 0,
  /** Surface marker dome (half sphere along the surface normal), unscaled radius. */
  MARKER_DOME_RADIUS: 0.35,
  /** Tinted patch on the surface around the dome, as a multiple of the dome radius. */
  MARKER_PATCH_RADIUS_FACTOR: 4,
  /** Patch opacity at its centre; it fades to 0 at its rim. */
  MARKER_PATCH_OPACITY: 0.35,
  /** Invisible pick target around the dome, as a multiple of the dome radius. */
  MARKER_HIT_RADIUS_FACTOR: 1.8,
  /** Resolution (px) of the patch's radial fade texture. */
  MARKER_PATCH_TEXTURE_SIZE: 128,
  MARKER_RENDER_ORDER: 1000,
  /** Marker world radius = distance * SCREEN_SPACE_SIZE (same apparent size as a sphere). */
  MARKER_SCREEN_SPACE_SIZE: 0.03,
  MARKER_MIN_SCALE: 0.15,
  MARKER_MAX_SCALE: 12,
} as const;

// ============================================================================
// UI Design System - Spacing, Borders, Shadows
// ============================================================================

// Border Radius (in pixels for programmatic use, use Tailwind classes in components)
/** Floating (draggable + resizable) window: persisted geometry + limits. */
export const FLOATING_WINDOW = {
  SOUND_EDITOR_STORAGE_KEY: 'soundisblue-sound-editor-window',
  SOUND_EDITOR_DEFAULT_SIZE: { w: 832, h: 640 },
  SETTINGS_PANEL_STORAGE_KEY: 'soundisblue-settings-panel-window',
  SETTINGS_PANEL_DEFAULT_SIZE: { w: 380, h: 560 },
  SETTINGS_PANEL_MIN_SIZE: { w: 300, h: 200 },
  /** Model-version "Changes" panel (opens docked right, then wherever the user drags it). */
  VERSION_REVIEW_STORAGE_KEY: 'soundisblue-version-review-panel-window',
  VERSION_REVIEW_DEFAULT_SIZE: { w: 340, h: 600 },
  VERSION_REVIEW_MIN_SIZE: { w: 300, h: 240 },
  MIN_SIZE: { w: 420, h: 320 },
  /** Px of the window that must stay inside the viewport when dragged. */
  VIEWPORT_MARGIN: 48,
  /** Thickness (px) of the invisible edge/corner resize grips. */
  HANDLE_SIZE: 6,
} as const;

export const UI_BORDER_RADIUS = {
  NONE: 0,
  SM: 4,      // Small radius - buttons, inputs
  MD: 8,      // Medium radius - cards, panels (PRIMARY)
  LG: 12,     // Large radius - modals, large cards
  XL: 16,     // Extra large radius
  FULL: 9999, // Fully rounded (circles, pills)
} as const;

// Spacing (in pixels, use Tailwind classes in components)
export const UI_SPACING = {
  XS: 4,
  SM: 8,
  MD: 12,
  LG: 16,
  XL: 24,
  XXL: 32,
} as const;

// Font Sizes (in pixels, use Tailwind classes in components)
export const UI_FONT_SIZE = {
  XS: 10,    // Extra small text
  SM: 12,    // Small text, labels (PRIMARY)
  BASE: 14,  // Base text, inputs
  MD: 16,    // Medium text
  LG: 18,    // Large text
  XL: 20,    // Extra large text
  XXL: 24,   // Headers
} as const;

// Line Thickness (for borders, strokes)
const UI_LINE_THICKNESS = {
  THIN: 1,      // Default borders
  MEDIUM: 2,    // Emphasized borders (PRIMARY)
  THICK: 3,     // Strong emphasis
  EXTRA_THICK: 4,
} as const;

// Shadows (CSS box-shadow values — defined in globals.css)
export const UI_SHADOWS = {
  NONE: "none",
  MD: "var(--shadow-md)",
  LG: "var(--shadow-lg)",
} as const;

// Transitions
export const UI_TRANSITIONS = {
  FAST: "150ms ease-in-out",
  NORMAL: "200ms ease-in-out",
  SLOW: "300ms ease-in-out",
  COLORS: "colors 200ms ease-in-out", // For Tailwind transition-colors
} as const;

// ============================================================================
// UI Design System - Component Specific
// ============================================================================

// Cards and Panels
export const UI_CARD = {
  PADDING: UI_SPACING.MD,    // p-3 (12px)
  BORDER_RADIUS: UI_BORDER_RADIUS.MD,
  BORDER_WIDTH: UI_LINE_THICKNESS.THIN,
  SHADOW: UI_SHADOWS.MD,
} as const;

/** CardSelect with this many options or fewer renders as TextSelect (inline labels). */
export const CARD_SELECT_INLINE_MAX_OPTIONS = 3;

/** Material dropdown max widths — trigger crops text; menu fits longest option up to max. */
export const MATERIAL_SELECT = {
  OBJECT_EXPLORER_TRIGGER_MAX_PX: 180,
  RESONANCE_TRIGGER_MAX_PX: 128,
  /** Width of the opened picker (MaterialList), whatever the trigger's width. */
  MENU_WIDTH_PX: 340,
  /** Tallest the opened picker grows: the rows area takes what is left of it after the search, category
   * chips, detail and footer (about 224 px), and scrolls. A viewport shorter than this caps it further. */
  MENU_MAX_HEIGHT_PX: 435,
  /** Trigger placeholder and clear-row label when no material is assigned. */
  PLACEHOLDER_LABEL: 'Select...',
  /** Clear-row label when the target surfaces already carry a material. */
  UNASSIGN_LABEL: 'Unassign (remove from simulation)',
  /** Option-label suffixes for user-defined materials. */
  CUSTOM_TAG: 'mine',
  SHARED_TAG: 'shared',
} as const;

/** Material picker (components/acoustics/MaterialList.tsx). */
export const MATERIAL_LIST = {
  SEARCH_PLACEHOLDER: 'Search materials',
  ALL_LABEL: 'All',
  EMPTY_MESSAGE: 'No material matches. Clear the search or pick All.',
  /** Absorption curve in a row (px) and its inner margin. */
  SPARK_W: 40,
  SPARK_H: 18,
  SPARK_PAD: 2,
  SPARK_STROKE: 1.5,
} as const;

/** Absorption band editor (components/acoustics/BandEditor.tsx); the plot is drawn in these units. */
export const BAND_EDITOR = {
  VIEW_W: 420,
  VIEW_H: 120,
  /** Plot margins: room for the y labels on the left and the last point on the right. */
  PAD_LEFT: 26,
  PAD_RIGHT: 22,
  PAD_TOP: 8,
  PAD_BOTTOM: 18,
  POINT_R: 5,
  /** Gridlines and y labels at these values. */
  GRID_VALUES: [0, 0.5, 1],
  /** Width of the number field under each point (px). */
  FIELD_W: 40,
} as const;

/**
 * User-defined acoustic materials (per-user library, backend routers/materials.py).
 * Mirrors CUSTOM_MATERIAL_* in backend/config/constants.py.
 */
export const CUSTOM_MATERIAL = {
  ID_PREFIX: 'user_',
  CENTER_FREQS: [125, 250, 500, 1000, 2000, 4000, 8000],
  COEFF_MIN: 0,
  COEFF_MAX: 1,
  COEFF_STEP: 0.01,
  DEFAULT_COEFF: 0.3,
  NAME_MAX_LEN: 60,
  DESCRIPTION_MAX_LEN: 240,
  NEW_LABEL: '+ New material…',
  MANAGE_LABEL: 'My materials',
  EDITOR_WIDTH: '30rem',
  MANAGER_WIDTH: '28rem',
  /** Mini histogram size in the manager list (px). */
  LIST_ICON_SIZE: 22,
} as const;

/**
 * Source directivity (per-sound radiation pattern + orientation; backend
 * routers/directivities.py). Mirrors DIRECTIVITY_* in backend/config/constants.py.
 */
export const DIRECTIVITY = {
  OMNI_ID: 'omni',
  ID_PREFIX: 'dir_',
  PRESET_PREFIX: 'preset_',
  /** Analytical Cardioid-family presets (same ids/labels as the backend). */
  ANALYTICAL_PRESETS: [
    { id: 'omni', label: 'Omnidirectional', p: 1 },
    { id: 'subcardioid', label: 'Subcardioid', p: 0.75 },
    { id: 'cardioid', label: 'Cardioid', p: 0.5 },
    { id: 'supercardioid', label: 'Supercardioid', p: 0.366 },
    { id: 'hypercardioid', label: 'Hypercardioid', p: 0.25 },
    { id: 'figure_eight', label: 'Figure-eight', p: 0 },
  ],
  /** Directional sources get `pos_x_y_z~d<hash8>` keys (utils/positionKey.ts). */
  KEY_SUFFIX_PREFIX: '~d',
  /** Orientation quantisation of the key hash (rad, ~0.06 deg). */
  ORIENTATION_QUANT_RAD: 1e-3,
  ACCEPT: '.sofa,.csv',
  ACCEPT_LABEL: 'SOFA, BRAS IR csv',
  NAME_MAX_LEN: 60,
  IMPORT_POLL_INTERVAL_MS: 800,
  /** Polar preview size (px) and plotted bands. */
  PREVIEW_W: 260,
  PREVIEW_H: 150,
  PREVIEW_MIN_DB: -30,
  PREVIEW_BANDS_HZ: [250, 1000, 4000],
  IMPORT_LABEL: '+ Import directivity…',
  MANAGE_LABEL: 'My directivities',
  DIALOG_WIDTH: '30rem',
  MANAGER_WIDTH: '28rem',
  /** Cone indicator on a directional sound sphere, relative to the sphere radius. */
  INDICATOR: { LENGTH_MULT: 1.8, RADIUS_MULT: 0.45, SEGMENTS: 14 },
  INDICATOR_OPACITY: 0.85,
  /** Option-label suffixes. */
  CUSTOM_TAG: 'mine',
  SHARED_TAG: 'shared',
  PREPARING_TAG: 'preparing…',
} as const;

/**
 * Real-time source directivity in the anechoic / ShoeBox playback modes
 * (lib/audio/utils/source-directivity.ts). Analytical patterns are an
 * angle-dependent gain; measured balloons a per-source convolver with the
 * nearest-direction impulse response, crossfaded when the direction changes.
 */
export const DIRECTIVITY_REALTIME = {
  /** Header of GET /api/directivities/{id}/balloon (mirrors DIRECTIVITY_BALLOON_MAGIC). */
  BALLOON_MAGIC: 'DIRB',
  BALLOON_HEADER_BYTES: 16,
  /** Crossfade between the two convolvers when the balloon direction changes (s). */
  CROSSFADE_S: 0.025,
  /** Smoothing of the analytical gain (setTargetAtTime time constant, s). */
  GAIN_SMOOTHING_S: 0.03,
  /** Source / listener moves below this distance do not re-evaluate the pattern (m). */
  MOVE_EPSILON_M: 0.005,
} as const;

/** Centered modal dialogs (components/ui/ModalShell.tsx). */
export const MODAL_SHELL = {
  DEFAULT_WIDTH: '26rem',
  MAX_HEIGHT: '86vh',
  PADDING_PX: 14,
  Z_INDEX: 99990, // below CardSelect menus (99999) / histograms (100000) so pickers inside a dialog open on top
} as const;

/** Reference-image thumbnail that opens the full image in a window (ImagePreviewButton). */
export const IMAGE_PREVIEW = {
  /** Window width (ModalShell caps it at 92vw). */
  MODAL_WIDTH: '60rem',
  /** Max image height inside the window (leaves room for the title row). */
  IMAGE_MAX_HEIGHT: '76vh',
  /** Thumbnail edge in the composer's image chip (px). */
  CHIP_THUMB_PX: 14,
  /** Thumbnail height in the Scene settings summary (px). */
  SUMMARY_THUMB_PX: 48,
} as const;

/** Text input / textarea look shared by dialog forms. */
export const FORM_FIELD_CLASS =
  'w-full px-2 py-1 text-xs bg-secondary-lighter text-foreground border border-secondary-light focus:outline-none focus:border-primary transition-colors';

// Sidebar breadcrumb right-click menu — lists the sibling cards at a parent
// section level and re-scopes the current child section without changing step.
// Sizing/placement tokens for `components/ui/ContextMenu.tsx`.
export const SIDEBAR_BREADCRUMB_MENU = {
  WIDTH: 200,                 // px — fixed menu width
  ESTIMATED_ITEM_HEIGHT: 30,  // px — used to clamp before the real height is measured
  VIEWPORT_MARGIN: 8,         // px — minimum distance from viewport edges after clamping
  Z_INDEX: 9999,              // matches the card context menu — both are body-portaled popups
} as const;

// Viewer right-click menu (components/ui/ActionMenu.tsx + scene/SceneContextMenu.tsx).
export const ACTION_MENU = {
  MIN_WIDTH: 220,             // px
  ICON_SIZE: 16,              // px — lucide icon size
  ICON_STROKE: 1.75,          // lucide stroke width
  ESTIMATED_ITEM_HEIGHT: 34,  // px — used to clamp before the real height is measured
  VIEWPORT_MARGIN: 8,         // px — minimum distance from viewport edges after clamping
  Z_INDEX: 9999,              // body-portaled popup, same layer as the other context menus
} as const;

// Self-positioned right-click menus (Card) — see hooks/useViewportClampedPosition.ts.
/** Cards scroll content revealed by an option into view (hooks/useRevealOnExpand.ts). */
export const CARD_REVEAL = {
  /** Content mounted within this long after a click / change counts as revealed by it. */
  INPUT_WINDOW_MS: 600,
  /** Space kept below the revealed content and above the control (px). */
  MARGIN_PX: 8,
  /** Inputs inside an element with this attribute (the card header) never reveal. */
  IGNORE_ATTR: 'data-no-reveal',
} as const;

/** The card header's close button asks once ("Remove?") and drops the question after this long. */
export const CARD_REMOVE_CONFIRM_MS = 2500;

export const POPUP_MENU = {
  VIEWPORT_MARGIN: 8,         // px — minimum distance from viewport edges after clamping
  MIN_WIDTH: 150,             // px — card right-click menu min width
  SUBMENU_GAP: 2,             // px — gap between a row and its flyout submenu
  PADDING_Y: 4,               // px — panel vertical padding (aligns a submenu's first row)
  Z_INDEX: 9999,
} as const;

// Sound focus (3D sphere ↔ DAW track ↔ sound card) — see uiStore.soundFocus
export const FOCUS_SCROLL = {
  OFFSET_PX: 8,               // px — gap kept above a card / track scrolled into view
  SETTLE_DELAY_MS: 120,       // ms — wait for a card's expand layout before scrolling to it
} as const;
/** ms — FPS turn toward a focused sound source. */
export const FPS_FACE_SOURCE_DURATION_MS = 400;

// Card info ("i") popover — click-to-open explanation panel on every card
// (bottom-right corner). Sizing/placement tokens for `components/ui/InfoPopover.tsx`.
export const CARD_INFO_POPOVER = {
  PANEL_WIDTH: 260,      // px — fixed panel width; text wraps inside it
  GAP: 6,                // px — gap between the "i" trigger and the panel
  VIEWPORT_MARGIN: 8,    // px — minimum distance from viewport edges after clamping
  TRIGGER_SIZE: "var(--chip-height)",  // trigger width and height (an icon button)
  ICON_SIZE: "11px",     // info glyph size inside the trigger
  Z_INDEX: 9999,         // matches the card context menu — both are body-portaled popups
} as const;

// 3D Scene Control Buttons (bottom-right corner)
export const UI_SCENE_BUTTON = {
  SIZE: "24px",              // w-6 h-6 (50% of original 48px)
  ICON_SIZE: "12px",         // w-3 h-3 (proportional to button size)
  BORDER_RADIUS: "4px",      // rounded (small radius for small buttons)
  GAP: "8px",                // gap-2 between buttons
} as const;

// Notifications (errorsStore + NotificationCenter scene panel)
export const NOTIFICATIONS = {
  TOAST_DURATION_MS: 5000,              // transient toast auto-dismiss delay
  PANEL_WIDTH: 340,                     // notification dropdown width (px)
  PANEL_MAX_HEIGHT: "min(420px, 60dvh)",// clamped-fluid scroll height
  BADGE_MAX: 9,                         // counts above this render as "9+"
} as const;

/** App wordmark (bottom-bar home button; the share view's static brand). */
export const APP_BRAND = 'Sound is blue';

/** App logo mark (components/ui/Logo.tsx). */
export const LOGO = {
  DEFAULT_SIZE: 16, // px: fits the 40px bottom bar beside the 14px wordmark
} as const;

/** Browser storage keys read outside their owning store (one definition per key). */
export const STORAGE_KEYS = {
  /** uiStore's Zustand persist entry (localStorage). */
  UI_STATE: 'soundisblue-ui-state',
  /** Speckle view mode: 'default' | 'acoustic' | 'dark' (localStorage). */
  VIEW_MODE: 'soundisblue-view-mode',
  /** Privacy notice acknowledgement (localStorage). */
  PRIVACY_ACK: 'soundisblue-privacy-ack',
  /** cardFlowStore's Zustand persist entry. */
  CARD_FLOW_STATE: 'soundisblue-cardflow-state',
  /** audioControlsStore's Zustand persist entry. */
  AUDIO_CONTROLS: 'soundisblue-audio-controls',
  /** rightSidebarStore's Zustand persist entry. */
  RIGHT_SIDEBAR: 'soundisblue-right-sidebar',
  /** Jobs to resume after a reload (lib/job-tracker.ts, localStorage). */
  INFLIGHT_JOBS: 'soundisblue-inflight-jobs',
  /** Pending grid-point IR jobs (hooks/useGridPointIR.ts, sessionStorage). */
  GRID_POINT_IR_JOBS: 'soundisblue-grid-point-ir-jobs',
} as const;

/** "beta" superscript on the bottom-bar wordmark (components/scene/BetaBadge.tsx). */
export const BETA_BADGE = {
  LABEL: 'β',
  TITLE: 'Sound is blue is in beta',
  MESSAGE: 'Updates land often and may reload the page without warning.',
} as const;

// Public read-only share view (/share/<share_id>) — backend routers/share.py.
export const SHARE_VIEW = {
  /** Route segment of the share page (app/share/[shareId]). */
  ROUTE_PREFIX: '/share',
  /** Unauthenticated backend prefix (backend PUBLIC_API_PREFIX); Cloudflare Access bypasses it. */
  PUBLIC_API_PREFIX: '/api/public',
  LOAD_FAILED: 'This shared soundscape could not be loaded.',
  BLOCKED_REQUEST: 'Not available in the shared view',
  /** Bottom-bar hint between the wordmark and the playback controls. */
  HEADPHONES_HINT: 'Use headphones!!',
  HEADPHONES_HINT_TITLE: 'The sound is spatial: headphones put you inside the scene',
  /** Bottom-bar button (right end) that replays the coach-mark tour. */
  REPLAY_TUTORIAL_LABEL: 'Tour',
  REPLAY_TUTORIAL_TITLE: 'Show the tutorial',
  HIDE_TUTORIAL_TITLE: 'Hide the tutorial',
  /** Line under the Object Explorer title: a left click on the model selects it there. */
  OBJECT_EXPLORER_HINT: 'Click an object in the 3D view to find it in this list',
  /** DOM id of that button — the hidden tour shrinks into it (ShareTutorial). */
  TOUR_BUTTON_ID: 'share-tour-button',
  /** iframe snippet defaults for the embed code. */
  EMBED_WIDTH: '100%',
  EMBED_HEIGHT: '600',
} as const;

// Settings → Share (designer side).
export const SHARE_SETTINGS = {
  SECTION_LABEL: 'Share',
  INTRO: 'Choose what anyone with the link can listen to. Viewers can only select and play, never edit.',
  SCENES: 'Sound scenes',
  SIMULATIONS: 'Acoustic simulations',
  LISTENERS: 'Listeners',
  LINKS: 'Linked groups',
  LINKS_HINT: 'Click an item, then an item in another column to link them; repeat for each link. Click a linked pair again to unlink it. An item can be in several links. Activating one item of a link activates the others.',
  LINKS_IN_EDITOR: 'Also apply links while editing',
  /** Groups list under the board. */
  BOARD_NO_LINKS: 'No links yet',
  BOARD_REMOVE_LINK: 'Remove this link',
  BOARD_LINK_SEPARATOR: ' → ',
  EMPTY_LIST: 'Nothing to share yet',
  /** Column headings of the link board. */
  BOARD_COLUMNS: { scene: 'Sound scenes', simulation: 'Simulations', listener: 'Listeners' },
  BOARD_EMPTY_COLUMN: 'Nothing shared',
  /** Horizontal gap between board columns — room for the connecting lines. */
  BOARD_COLUMN_GAP_PX: 18,
  BOARD_LINE_OPACITY: 0.35,
  BOARD_LINE_SELECTED_OPACITY: 0.9,
  BOARD_LINE_WIDTH: 1.25,
  /** Dash of a scene→listener line that passes behind the simulations column. */
  BOARD_SKIP_DASH: '3 3',
  CREATE: 'Create share link',
  COPY_LINK: 'Copy link',
  COPY_EMBED: 'Copy embed code',
  COPIED: 'Copied',
  REGENERATE: 'New link',
  REGENERATE_CONFIRM: 'The current link stops working. Continue?',
  REVOKE: 'Stop sharing',
  REVOKE_CONFIRM: 'Anyone with the link loses access. Continue?',
  NO_PROJECT: 'Open a project to share it.',
  COPIED_RESET_MS: 1500,
} as const;

// Helper hint — transient bottom-right viewer hint positioned left of the scene control buttons.
export const UI_HELPER_HINT = {
  BOTTOM: 56,                 // px above the bottom edge (clears the Object Explorer toggle)
  BUTTON_COLUMN_MARGIN: 10,   // px — same margin the scene control buttons use from the screen edge
  GAP_BETWEEN_BUTTONS: 10,    // px gap between the control button column and the hint
  Z_INDEX: 300,               // above the timeline panel (z-index 200) so it is always on top
  DURATION_MS: 6000,          // how long the hint stays visible before fading away
  FADE_MS: 400,               // opacity transition duration
} as const;

// Compact play/pause/stop control shown at the bottom-center of the 3D scene
// when the DAW timeline panel is hidden. Replaced by DAWTimeline when shown.
// Chrome mirrors the top-center SceneViewModeToolbar so both read as one system.


// Right Sidebar (Object Explorer)
export const UI_RIGHT_SIDEBAR = {
  WIDTH: 260,                // Default width in pixels
  HEADER_HEIGHT: 48,         // Header height in pixels
  PADDING: UI_SPACING.MD,    // Internal padding
  TREE_ITEM_HEIGHT: 24,      // Height of each tree item in pixels (one line: the control height)
  TREE_WINDOW_OVERSCAN: 8,   // Rows rendered above/below the visible tree viewport
  TREE_WINDOW_INITIAL_ROWS: 30, // Rows rendered before the tree viewport is measured
  TREE_MAX_HEIGHT: 700,      // Maximum height of scrolling tree view
  // Background: 'white' — inlined in RightSidebar.tsx
  // Border color: 'var(--color-secondary-light)' — inlined in RightSidebar.tsx
  BORDER_WIDTH: UI_LINE_THICKNESS.THIN,
} as const;

// Sidebar Resize Constraints
// Live default/min/max come from `--sidebar-*-width` in globals.css (fixed px
// per resolution band). These values are JS fallbacks when CSS is unavailable.
export const UI_SIDEBAR_RESIZE = {
  // Left sidebar content panel (excludes vertical tab bar)
  LEFT_MIN_WIDTH: 180,
  LEFT_MAX_WIDTH: 640,
  LEFT_DEFAULT_WIDTH: 280,

  // Right sidebar total width
  RIGHT_MIN_WIDTH: 180,
  RIGHT_MAX_WIDTH: 640,
  RIGHT_DEFAULT_WIDTH: 280,

  // Right sidebar vertical split — fraction of height taken by the Acoustics
  // (simulation) section; the Listeners section fills the remainder.
  RIGHT_SPLIT_DEFAULT_RATIO: 0.65,
  RIGHT_SPLIT_MIN_RATIO: 0.25,
  RIGHT_SPLIT_MAX_RATIO: 0.85,

  // Resize handle visual / hit area
  HANDLE_WIDTH: 3,           // px — visible highlight bar
  HANDLE_HIT_AREA: 8,        // px — actual pointer hit area
} as const;

// Collapse/expand toggle handle — a soft circular button offset from the
// sidebar edge with a fixed gap (both states). When expanded, the sidebar's
// own edge gets a smooth inward notch (see utils/sidebarEdgeNotch.ts) near
// the button instead of a hard straight border. See Sidebar.tsx / RightSidebar.tsx.
export const UI_SIDEBAR_TOGGLE = {
  DIAMETER: 30,              // px — circle diameter
  ICON_WIDTH: 12,
  ICON_HEIGHT: 12,
  MARGIN: 12,                // px — gap between the sidebar edge and the button
  LABEL_OFFSET: 10,          // px — gap between the button and its hover label
  NOTCH_HEIGHT: 100,         // px — total vertical span of the expanded-state edge notch
  NOTCH_DEPTH: 12,           // px — how far inward the sidebar edge dips at the notch
  // Transient reminder flashed on the collapsed expand handle when "Play all"
  // starts while an applied (completed) acoustic card is expanded.
  CONVOLUTION_HINT: 'An acoustic card is currently applied',
  HINT_DURATION: 3000,       // ms — how long the transient hint stays visible
} as const;

// ============================================================================
// Fluid Design Tokens (UI Scale System)
// ============================================================================
// Assigns every layout surface a scaling class (see utils/scale.ts):
//   physical  — constant CSS px, zoom/DPI invariant (text, hit targets, hairlines)
//   fluid     — proportional to the viewport (constant fraction of the window)
//   clamped   — fluid between a hard physical min/max
//
// Left/right sidebar widths are NOT fluid. They are fixed CSS px per
// resolution band (`--sidebar-*-width` in globals.css), with JS fallbacks in
// UI_SIDEBAR_RESIZE. Other surfaces still use `.FRACTION` + `.MIN` / `.MAX`.
export const UI_SCALE = {
  /**
   * Max height of scrollable card bodies / list panels as a clamped-fluid
   * fraction of viewport height, so they neither clip on short screens nor
   * leave dead space on tall ones.
   */
  SCROLL_MAX_HEIGHT: { FRACTION: 0.45, MAX: 720 },
  /** ObjectExplorer tree max height (fraction of viewport height). */
  TREE_MAX_HEIGHT: { FRACTION: 0.60 },
  /** Floating ObjectExplorerPanel default height (clamped-fluid). */
  OBJECT_EXPLORER_PANEL_HEIGHT: { FRACTION: 0.60, MIN: 200, MAX: 800 },
} as const;

// ============================================================================
// Default Sound Generation Values (Consolidated)
// ============================================================================
// Default FPS listener orientation: the direction the camera faces when entering first-person mode.
// Expressed as an offset added to the receiver position to form the look-at target.
// (0, 1, 0) = face +Y in Speckle's Z-up coordinate system (horizontal "north").
export const DEFAULT_LISTENER_ORIENTATION = { x: 0, y: 1, z: 0 } as const;

export const DEFAULT_DURATION_SECONDS = 5;
/** Default length of a generated background bed (seamless loop), in seconds. */
export const DEFAULT_BACKGROUND_DURATION_SECONDS = 30;
export const DEFAULT_GUIDANCE_SCALE = 4.5;
export const DEFAULT_DIFFUSION_STEPS = 50;
export const DEFAULT_SEED_COPIES = 1;
/** Maximum number of audio variants generated per sound card (matches the Variants slider). */
export const MAX_SEED_COPIES = 5;
/** Calibration level of a sound file (dBFS): the files' base (`globalBaseDbfs`), not a sound's level. */
export const DEFAULT_DBFS = -18;
export const DBFS_MIN = -60;

/**
 * Level of a sound: dB(A) at 1 m from the source (a global room tone: dB(A) in the room).
 * Playback gain follows from it (lib/audio/utils/calibrated-level.ts); per-category
 * defaults and clamps apply where a level is created (LLM, scene edit, new cards).
 */
export const LEVEL_DBA = {
  MIN: 20,
  MAX: 110,
  DEFAULTS: { speech: 60, sound_event: 65, background: 40 },
  CLAMP: { speech: [35, 85], sound_event: [30, 105], background: [20, 80] },
  /** Highest playback gain of a sound over its file's calibration base (dB). */
  MAX_GAIN_OVER_BASE_DB: 30,
} as const;

/**
 * Scene listening gain (dB) on the master bus, before the limiter: calibrated levels
 * play quieter than the old dBFS faders (speech at 60 dB(A) is 20 dB under a default
 * sound), so a new scene starts at +20 dB; a scene saved before it has none (0 dB).
 */
export const LISTENING_GAIN = { NEW_SCENE_DB: 20, MIN: -20, MAX: 40 } as const;

/**
 * Level profiles of sound files (POST /api/sounds/level-profiles, hooks/useLevelProfiles.ts):
 * files per request (at most backend LEVEL_PROFILES_MAX_FILES), small so profiles arrive as
 * they are measured.
 */
export const LEVEL_PROFILE = { BATCH_FILES: 20 } as const;

/**
 * `version` of a saved scene (soundscape.json). 1.1 stores levels as dB(A) at 1 m
 * (`level_dba`) next to the legacy dBFS fields; 1.0 (or no version) stored dBFS only.
 */
export const SCENE_DOCUMENT_VERSION = { CURRENT: '1.1', DBFS_LEVELS: '1.0' } as const;

// Scenario / Foley Artist — "Sound detail" level sent as `sound_detail` to
// /api/foley-artist. Mirrors FOLEY_SOUND_DETAIL_LEVELS in backend/config/constants.py.
export const FOLEY_SOUND_DETAIL_OPTIONS: ReadonlyArray<{
  value: FoleySoundDetail;
  label: string;
  title: string;
}> = [
  { value: 'essential', label: 'Essential', title: 'Broad categories only: all footsteps together, all furniture handling together (up to ~5 sound events)' },
  { value: 'balanced', label: 'Balanced', title: 'Split when the source or action clearly differs, e.g. chair scrape vs. chair creak (up to ~10 sound events)' },
  { value: 'detailed', label: 'Detailed', title: 'Split by source, action and material, e.g. footsteps on carpet vs. parquet (up to ~16 sound events)' },
  { value: 'exhaustive', label: 'Exhaustive', title: 'Every distinct audible interaction gets its own sound; only true repeats are merged (up to ~24 sound events)' },
];
export const DEFAULT_FOLEY_SOUND_DETAIL: FoleySoundDetail = 'detailed';
export const FOLEY_SOUND_DETAIL_HINT =
  "How finely the scenario's actions are split into sound events. A quiet scenario still gets few. Background and speech are not counted.";

// Scene "Atmosphere" sent as `liveliness` to the scenarist, foley and speech agents.
// Mirrors SCENE_LIVELINESS_LEVELS in backend/config/constants.py. The crowd-bed
// fields drive the murmur bed added when more people are present than speak
// (utils/crowdBed.ts).
export const SCENE_LIVELINESS_OPTIONS: ReadonlyArray<{
  value: SceneLiveliness;
  label: string;
  title: string;
  /** Silent people (present but not speaking) needed before a crowd murmur bed is added. */
  crowdMinSilentPeople: number;
}> = [
  { value: 'calm', label: 'Calm', title: 'Unhurried and quiet: slow activities, sparse conversation, few off-screen sounds', crowdMinSilentPeople: 4 },
  { value: 'normal', label: 'Normal', title: 'An ordinary level of activity for this place and time', crowdMinSilentPeople: 3 },
  { value: 'lively', label: 'Lively', title: 'Busy: frequent actions, near-continuous conversation, several off-screen sounds', crowdMinSilentPeople: 2 },
];
export const DEFAULT_SCENE_LIVELINESS: SceneLiveliness = 'normal';
export const SCENE_LIVELINESS_HINT =
  'How busy the scene is: how often activities repeat, how much people talk, and how many off-screen sounds the place has.';

// Per-occurrence variation (lib/audio/utils/clip-variation.ts): each played
// occurrence of a repeated sound event gets a small, stable pitch + level offset
// so repeats do not sound like the same clip retriggered. Speech and beds are
// never varied. `scale` multiplies the base ranges per sound mode.
export const CLIP_VARIATION = {
  /** Base pitch range (± cents) at scale 1. 50 ct ≈ ±0.5 semitone ≈ ±3 % length. */
  DETUNE_CENTS: 50,
  /** Base level range (± dB) at scale 1. */
  GAIN_DB: 2,
  /** Hand-set bounds in the clip menu sliders. */
  MAX_DETUNE_CENTS: 100,
  MAX_GAIN_DB: 4,
  /** Clip label shown only when the clip is at least this wide. */
  LABEL_MIN_WIDTH_PX: 70,
  DEFAULT_MODE: 'subtle' as ClipVariationMode,
  MODES: [
    { value: 'off', label: 'Off', title: 'Every occurrence plays the clip unchanged', scale: 0 },
    { value: 'subtle', label: 'Subtle', title: 'About ±0.5 semitone and ±2 dB per occurrence', scale: 1 },
    { value: 'strong', label: 'Strong', title: 'About ±1 semitone and ±4 dB per occurrence', scale: 2 },
  ] as ReadonlyArray<{ value: ClipVariationMode; label: string; title: string; scale: number }>,
} as const;

// Crowd murmur bed (utils/crowdBed.ts): an indistinct-voices background added to a
// scene with speech when more people are present than speaking voices. Its level is
// N silent people talking at normal effort, as uncorrelated sources: PERSON_LEVEL_DBA
// + 10·log10(N) dB(A) at 1 m, split over up to MAX_POINTS positioned points spread
// over the speakers' places (each point −10·log10(points)).
export const CROWD_BED = {
  /** An existing bed whose name/description matches this already covers the crowd. */
  EXISTING_BED_PATTERN: /murmur|chatter|crowd|walla|babble/i,
  /** From this many silent people on, the bed is described as a busy room. */
  LARGE_GROUP_SIZE: 10,
  /** Level of one person of the crowd, dB(A) at 1 m: normal vocal effort (ISO 9921). */
  PERSON_LEVEL_DBA: LEVEL_DBA.DEFAULTS.speech,
  /** Positioned points the crowd is split over, at most. */
  MAX_POINTS: 3,
  /** Entry ids are this prefix + 1..MAX_POINTS. */
  ENTRY_ID_PREFIX: 'crowd_murmur_',
  DURATION: '00:30',
  SMALL_DESCRIPTION: 'soft indistinct conversation of a few people nearby, no clear words',
  LARGE_DESCRIPTION: 'busy room walla of many indistinct voices, no clear words',
  SOUND_NAME: 'crowd murmur',
  /**
   * Detail added to the prompt of each point after the first: generated files are named by a hash of
   * their prompt, so identical prompts would give one identical clip at every point (a correlated,
   * comb-filtered phantom instead of a spread crowd).
   */
  POINT_DETAILS: ['', 'a different group of voices', 'yet another group of voices, slightly farther'],
} as const;

// Position Generation (for sound sphere spacing)
// These values match the backend's position calculation logic
// Used to space sounds evenly when no bounding box is provided
export const DUPLICATE_POSITION_OFFSET = 1.5;  // Offset for duplicated sound sphere (meters)

// Spiral Placement (for sound spheres and receivers within bounding box)
export const SPIRAL_PLACEMENT = {
  ANGLE_INCREMENT: Math.PI / 4,  // 45 degrees between elements in radians
  RADIUS_INCREMENT: 0.5,         // How much the radius grows per spiral turn
  INITIAL_RADIUS: 1,             // Starting radius for first element
  MIN_SPACING: 0.3,              // Minimum distance between elements
  /** Distance threshold (meters) to detect camera movement between placements */
  CAMERA_MOVE_THRESHOLD: 1.0,
} as const;

// Audio Generation Models
export const AUDIO_MODEL_TANGOFLUX = "tangoflux";
export const AUDIO_MODEL_AUDIOLDM2 = "audioldm2";
export const AUDIO_MODEL_ELEVENLABS = "elevenlabs";
export const AUDIO_MODEL_SA3 = "stable-audio-3";
const AUDIO_MODEL_TTS = "gemini-tts";
export const DEFAULT_AUDIO_MODEL = AUDIO_MODEL_ELEVENLABS;

// Stable Audio 3 (small-sfx) — text-to-audio plus the FX restyle/inpaint effect.
export const STABLE_AUDIO_MODES = {
  RESTYLE: "restyle",
  INPAINT: "inpaint",
  EXTEND: "extend",
} as const;
// Stable Audio 3 uses the app-wide diffusion steps (advanced settings) and its
// own guidance (model CFG scale), restrained to [0, 1] with 0.9 recommended.
export const STABLE_AUDIO_DEFAULT_STEPS = 25;
export const STABLE_AUDIO_DEFAULT_GUIDANCE = 0.9;
export const STABLE_AUDIO_GUIDANCE_MIN = 0;
export const STABLE_AUDIO_GUIDANCE_MAX = 1;
export const STABLE_AUDIO_GUIDANCE_STEP = 0.05;
export const STABLE_AUDIO_DEFAULT_STRENGTH = 0.9;
export const STABLE_AUDIO_DEFAULT_DURATION_PADDING_SEC = 6;
export const STABLE_AUDIO_EXTEND_DEFAULT_SECONDS = 10;
// = backend STABLE_AUDIO_MAX_DURATION_S: small-sfx generates at most 120 s (its 5,292,032-sample window).
export const STABLE_AUDIO_EXTEND_MAX_SECONDS = 120;

// ElevenLabs Sound Effects
// duration_seconds is never sent: sustained scene sounds get their target length
// as a text hint (", 3 seconds" — measured exact on v3, like duration_seconds),
// everything else lets the model pick. Looping is opt-in and defaults to on for
// background beds.
export const DEFAULT_SOUND_LOOP = false;
// Raw `pcm_<rate>` responses are INTERLEAVED STEREO int16 (measured 2026-11-25 on
// v2 and v3: every clip was exactly 2× the requested length when read as mono).
// The client downmixes to mono before wrapping it in a WAV header.
export const ELEVENLABS_PCM_CHANNELS = 2;
// Appended to a text-to-audio card prompt sent directly to ElevenLabs (not to
// LLM scene prompts, which the foley agent writes in ElevenLabs style itself).
// Positive wording: "no reverb" can pull reverb in, since the model keys on words.
export const ELEVENLABS_DRY_PROMPT_SUFFIX = "dry, close-mic, isolated SFX";
// SFX v3 (GA Nov 2026). v2 (`eleven_text_to_sound_v2`) is deprecated, removed 2027-03-01.
export const ELEVENLABS_MODEL_ID = "eleven_text_to_sound_v3";
export const ELEVENLABS_DURATION_MIN = 0.5;
export const ELEVENLABS_DURATION_MAX = 30;
// HTTP statuses ElevenLabs returns when an output format (e.g. pcm_48000) isn't
// allowed for the account's plan → fall back to the default MP3 format.
export const ELEVENLABS_FORMAT_REJECTED_STATUSES: ReadonlySet<number> = new Set([400, 403, 422]);
// Neither a key typed in Settings nor the server's key (services/elevenlabsAvailability.ts).
export const ELEVENLABS_UNAVAILABLE =
  'ElevenLabs needs a key. Add yours in Settings, API tokens, or ask the administrator to add one for the server.';
export const DEFAULT_PROMPT_INFLUENCE = 0.3;
export const PROMPT_INFLUENCE_MIN = 0;
export const PROMPT_INFLUENCE_MAX = 1;
export const PROMPT_INFLUENCE_STEP = 0.05;

// LLM Models — Gemini: only the latest Flash (3.8) and the current Pro (3.1).
// All Gemini 2.5 and older models were removed.
export const LLM_MODEL_GEMINI_FLASH = "gemini-3.8-flash";
export const LLM_MODEL_GEMINI_PRO = "gemini-3.1-pro-preview";
const LLM_MODEL_OPENAI = "openai";
const LLM_MODEL_ANTHROPIC = "anthropic";

// Latest Flash model is the default.
export const DEFAULT_LLM_MODEL = LLM_MODEL_GEMINI_FLASH;

// 3D model analysis: above this many visible entities the Analyze card warns
// that the LLM will be slow and suggests hiding layers.
export const MODEL_ANALYSIS_ENTITY_WARNING = 1000;

// Frontend-only service version strings (for Card version display)
export const ELEVENLABS_SERVICE_VERSION = "@elevenlabs/elevenlabs-js 2.35.0";
export const GOOGLE_SOUND_LIBRARY_SERVICE_VERSION = "Google Sound Library v1";

// Audio Model Display Names
export const AUDIO_MODEL_NAMES: Record<string, string> = {
  [AUDIO_MODEL_TANGOFLUX]: "TangoFlux",
  [AUDIO_MODEL_AUDIOLDM2]: "AudioLDM2",
  [AUDIO_MODEL_ELEVENLABS]: "ElevenLabs",
  [AUDIO_MODEL_SA3]: "Stable Audio 3 (SFX)",
  [AUDIO_MODEL_TTS]: "Gemini TTS",
};

export const AUDIO_MODEL_DESCRIPTIONS: Record<string, string> = {
  [AUDIO_MODEL_TANGOFLUX]: "Slow, high-quality text-to-audio generation",
  [AUDIO_MODEL_ELEVENLABS]: "Industry standard Cloud-based sound effects via ElevenLabs (not free)",
  [AUDIO_MODEL_SA3]: "Fast, mid-quality text-to-audio generation. Also powers the Restyle / Inpaint FX effect",
};

// Gemini TTS models — keys must match backend TTS_MODEL_* constants.
// Gemini 3.8 TTS only (2.5 and 3.1-preview removed).
const TTS_MODEL_GEMINI_FLASH = "gemini-3.8-flash-tts";
const TTS_MODEL_GEMINI_FLASH_LITE = "gemini-3.8-flash-lite-tts";
export const TTS_AVAILABLE_MODELS = [
  TTS_MODEL_GEMINI_FLASH,
  TTS_MODEL_GEMINI_FLASH_LITE,
] as const;
export const DEFAULT_TTS_MODEL = TTS_MODEL_GEMINI_FLASH;
export const TTS_MODEL_NAMES: Record<string, string> = {
  [TTS_MODEL_GEMINI_FLASH]: "Gemini 3.8 Flash TTS",
  [TTS_MODEL_GEMINI_FLASH_LITE]: "Gemini 3.8 Flash-Lite TTS",
};

// TTS Voice options
export const TTS_VOICES = [
  { value: "Kore", label: "Chloe (Firm)" }, // Femme
  { value: "Fenrir", label: "Felix (Excitable)" }, // Homme
  { value: "Puck", label: "Max (Upbeat)" }, // Homme
  { value: "Charon", label: "Leo (Informative)" }, // Homme
  { value: "Leda", label: "Emma (Young)" }, // Femme
  { value: "Orus", label: "Lucas (Firm)" }, // Homme
  { value: "Achird", label: "Alex (Friendly)" }, // Homme
  { value: "Achernar", label: "Sofia (Soft)" }, // Femme
  { value: "Algenib", label: "David (Gritty)" }, // Homme
  { value: "Algieba", label: "Oliver (Smooth)" }, // Homme
  { value: "Alnilam", label: "Thomas (Firm)" }, // Homme
  { value: "Aoede", label: "Mia (Breezy)" }, // Femme
  { value: "Callirrhoe", label: "Elena (Calm)" }, // Femme
  { value: "Despina", label: "Clara (Smooth)" }, // Femme
  { value: "Enceladus", label: "Gabriel (Breathy)" }, // Homme
  { value: "Erinome", label: "Eva (Open)" }, // Femme
  { value: "Gacrux", label: "Luna (Mature)" }, // Femme
  { value: "Iapetus", label: "Victor (Clear)" }, // Homme
  { value: "Laomedeia", label: "Lara (Upbeat)" }, // Femme
  { value: "Autonoe", label: "Sara (Bright)" }, // Femme
  { value: "Pulcherrima", label: "Julia (Direct)" }, // Femme
  { value: "Rasalgethi", label: "Oscar (Informative)" }, // Homme
  { value: "Sadachbia", label: "Arthur (Lively)" }, // Homme
  { value: "Sadaltager", label: "Louis (Knowledgeable)" }, // Homme
  { value: "Schedar", label: "Marcus (Even)" }, // Homme
  { value: "Sulafat", label: "Maya (Warm)" }, // Femme
  { value: "Umbriel", label: "Simon (Casual)" }, // Homme
  { value: "Vindemiatrix", label: "Nina (Sweet)" }, // Femme
  { value: "Zephyr", label: "Zoe (Bright)" }, // Femme
  { value: "Zubenelgenubi", label: "Benjamin (Relaxed)" }, // Homme
] as const;

export const TTS_DEFAULT_VOICE = "Kore";
export const TTS_DEFAULT_LANGUAGE = "English";

/**
 * TTS delivery style (card field `voice_style`, Gemini `speech_metadata.style`).
 * Helpers are one-click English directions the card toggles in/out of the
 * comma-separated style text. Their level effect lives in the backend
 * (SPEECH_EFFORT_LEVELS_DBA in backend/config/constants.py): whisper/soft play quieter,
 * shout/angry louder when the scene is orchestrated.
 */
export const TTS_STYLE = {
  MAX_CHARS: 200, // = backend TTS_STYLE_MAX_CHARS
  SEPARATOR: ", ",
  PLACEHOLDER: "Neutral — e.g. whispering, excited and fast",
  PRESETS: [
    { label: "Whisper", value: "whispering" },
    { label: "Soft", value: "soft and quiet" },
    { label: "Shout", value: "shouting" },
    { label: "Angry", value: "angry" },
    { label: "Excited", value: "excited" },
    { label: "Sad", value: "sad" },
    { label: "Tired", value: "tired" },
    { label: "Fast", value: "fast" },
    { label: "Slow", value: "slow" },
  ],
} as const;

/**
 * TTS language / dialect resolution UI (components/ui/TtsLanguageInput.tsx,
 * hooks/useTtsLanguageResolver.ts). Gemini 3.8 speaks the language of the text;
 * the dialect/accent comes from the voice — a regional library voice or a
 * user-created custom voice (backend routers/tts_voices.py).
 */
export const TTS_LANGUAGE = {
  /** Poll interval while a custom voice is being created (≈30 s per voice). */
  CUSTOM_VOICE_POLL_MS: 2000,
  /** Give up polling a custom-voice job after this long. */
  CUSTOM_VOICE_TIMEOUT_MS: 5 * 60 * 1000,
  DATALIST_ID: 'tts-language-suggestions',
  PLACEHOLDER: 'e.g. Swiss German, Egyptian Arabic, Glasgow English',
  DESCRIPTION_ROWS: 3,
  DESCRIPTION_MAX: 600,
} as const;

/**
 * Bare character name → Gemini TTS voice value. Mirrors the backend
 * `TTS_VOICE_CHARACTERS` in backend/config/constants.py (keep the two in sync).
 * The speech agent picks character names EXCLUSIVELY from these keys, so this is
 * the authoritative lookup — do NOT match against `TTS_VOICES[].label` (which is
 * e.g. "Alex (Friendly)" and never equals the bare character name "Alex").
 */
const TTS_CHARACTER_VOICES: Record<string, string> = {
  Chloe: "Kore",
  Felix: "Fenrir",
  Max: "Puck",
  Leo: "Charon",
  Emma: "Leda",
  Lucas: "Orus",
  Alex: "Achird",
  Sofia: "Achernar",
  David: "Algenib",
  Oliver: "Algieba",
  Thomas: "Alnilam",
  Mia: "Aoede",
  Elena: "Callirrhoe",
  Clara: "Despina",
  Gabriel: "Enceladus",
  Eva: "Erinome",
  Luna: "Gacrux",
  Victor: "Iapetus",
  Lara: "Laomedeia",
  Sara: "Autonoe",
  Julia: "Pulcherrima",
  Oscar: "Rasalgethi",
  Arthur: "Sadachbia",
  Louis: "Sadaltager",
  Marcus: "Schedar",
  Maya: "Sulafat",
  Simon: "Umbriel",
  Nina: "Vindemiatrix",
  Zoe: "Zephyr",
  Benjamin: "Zubenelgenubi",
};

/** Reverse map: Gemini voice value → character display name (e.g. "Achird" → "Alex"). */
export const TTS_VOICE_TO_CHARACTER: Record<string, string> = Object.fromEntries(
  Object.entries(TTS_CHARACTER_VOICES).map(([character, voice]) => [voice, character]),
);

/** Resolve a bare character name to its Gemini voice value (case-insensitive); undefined when unknown. */
export function resolveVoiceForCharacter(character: string | undefined | null): string | undefined {
  if (!character) return undefined;
  const key = character.trim();
  if (!key) return undefined;
  const direct = TTS_CHARACTER_VOICES[key];
  if (direct) return direct;
  const lower = key.toLowerCase();
  const match = Object.keys(TTS_CHARACTER_VOICES).find((c) => c.toLowerCase() === lower);
  return match ? TTS_CHARACTER_VOICES[match] : undefined;
}

export const LLM_MODEL_NAMES: Record<string, string> = {
  [LLM_MODEL_GEMINI_FLASH]: "Gemini 3.8 Flash",
  [LLM_MODEL_GEMINI_PRO]: "Gemini 3.1 Pro",
  [LLM_MODEL_OPENAI]: "ChatGPT (GPT-4o)",
  [LLM_MODEL_ANTHROPIC]: "Claude 3.5 Sonnet",
};

// Provider keys — must match backend LLM_PROVIDER_* constants
const LLM_PROVIDER_GOOGLE    = "google";
const LLM_PROVIDER_OPENAI    = "openai";
const LLM_PROVIDER_ANTHROPIC = "anthropic";

// Maps each model key to its provider key
export const LLM_MODEL_TO_PROVIDER: Record<string, string> = {
  [LLM_MODEL_GEMINI_FLASH]:   LLM_PROVIDER_GOOGLE,
  [LLM_MODEL_GEMINI_PRO]:     LLM_PROVIDER_GOOGLE,
  [LLM_MODEL_OPENAI]:         LLM_PROVIDER_OPENAI,
  [LLM_MODEL_ANTHROPIC]:      LLM_PROVIDER_ANTHROPIC,
};

/**
 * Coerce a (possibly stale, persisted) LLM model id to a currently supported
 * one. Soundscapes saved before the Gemini 3.8 migration may hold removed ids
 * (e.g. "gemini-2.5-flash") — fall back to the default instead of breaking.
 */
export function normalizeLlmModel(model: string | null | undefined): string {
  if (model && model in LLM_MODEL_NAMES) return model;
  return DEFAULT_LLM_MODEL;
}

/**
 * Coerce a (possibly stale, persisted) TTS model id to a currently supported
 * one. Saved soundscapes / user prefs may hold removed ids (e.g.
 * "gemini-2.5-flash-preview-tts"); the backend rejects those with HTTP 400.
 */
export function normalizeTtsModel(model: string | null | undefined): string {
  if (model && (TTS_AVAILABLE_MODELS as readonly string[]).includes(model)) return model;
  return DEFAULT_TTS_MODEL;
}

// A transient status miss (e.g. a momentary 404 from the unified job endpoint)
// must not abort a running LLM job's poll — the in-process job keeps running
// server-side. The client tolerates this many consecutive "not found" polls
// before treating the job as gone. See pollLlmJob in store/analysisStore.ts.
export const LLM_JOB_STATUS_MISS_TOLERANCE = 5;

// Same for a pyroom simulation poll: the job runs in a worker process, so a
// failed status check (e.g. a 502 while the API restarts on deploy) must not mark
// the card as failed. Consecutive failures tolerated (~30 s at 1–1.5 s per poll).
export const SIMULATION_STATUS_MISS_TOLERANCE = 20;

// In-flight job records (lib/job-tracker.ts) and backend-listed jobs are recovered
// for this long after submission. Simulations run for over an hour, and the
// backend keeps a finished simulation's record (GET /api/finished-simulations) as
// long as the temp janitor keeps its IR files: TEMP_JANITOR_MAX_AGE_H (24 h).
export const JOB_RECOVERY_MAX_AGE_MS = 24 * 60 * 60 * 1000;

// `getJobStatus` reports a job the backend no longer knows (its Redis hash
// expired JOB_RESULT_TTL_S after it finished) with this error.
export const JOB_NOT_FOUND_ERROR = 'Job not found or expired';

// While a simulation card is running or waits on a run id, the page re-checks the
// backend's finished-simulation records this often, so a result is applied even
// when the poll that submitted it died (closed/crashed tab, remount).
export const FINISHED_SIMULATION_RECONCILE_INTERVAL_MS = 20_000;

export const DEFAULT_SOUND_CONFIG = {
  prompt: "",
  duration: DEFAULT_DURATION_SECONDS,
  guidance_scale: DEFAULT_GUIDANCE_SCALE,
  negative_prompt: "",
  seed_copies: DEFAULT_SEED_COPIES,
  interval_seconds: 0,
};

// Audio Playback Configuration
export const AUDIO_PLAYBACK = {
  // Default interval in seconds when not specified
  DEFAULT_INTERVAL_SECONDS: 5,

  // Default absolute jitter applied to each iteration's interval (seconds).
  // Each iteration fires at intervalMs ± random(0, jitter), clamped to ≥ 0.
  DEFAULT_INTERVAL_JITTER_SECONDS: 0,

  // Fixed timeline length in milliseconds (visual + audio are both bounded to this).
  TIMELINE_FIXED_DURATION_MS: 60_000, // 1 minute

  // Seam fade (ms) applied at each loopable window edge so the wrap is silent.
  LOOPABLE_SEAM_FADE_MS: 5,

  // Subtle fade (ms) applied to non-looping, non-background one-shot clips so
  // their abrupt start/end does not click.
  ONE_SHOT_FADE_IN_MS: 8,
  ONE_SHOT_FADE_OUT_MS: 20,
} as const;

// ============================================================================
// File Type Configuration
// ============================================================================

// Model File Extensions
export const MODEL_FILE_EXTENSIONS = ['.3dm', '.obj', '.stl', '.glb', '.ply'];

// Audio File Extensions
export const AUDIO_FILE_EXTENSIONS = ['.wav', '.mp3', '.ogg', '.flac', '.m4a', '.aac', '.wma'];

// ============================================================================
// Text Generation Configuration
// ============================================================================
export const DEFAULT_NUM_SOUNDS = 5;
export const NUM_SOUNDS_MIN = 1;
export const NUM_SOUNDS_MAX = 30;

// Max simultaneous per-item generations within each non-ML sound-generation lane.
// The GPU (TangoFlux) and TTS lanes are single serial jobs; these caps apply to the
// client-side pools (ElevenLabs browser calls + calibration/download loops) so a
// "Generate all" fans out across lanes without hammering an external API or the
// backend threadpool.
export const SOUND_GEN_CONCURRENCY = {
  ELEVENLABS: 5,
  CALIBRATE: 3,
  CATALOG: 3,
} as const;

// ============================================================================
// Google Sound Catalog Configuration
// ============================================================================
export const CATALOG_BASE_URL = 'https://developers.google.com/assistant/tools/sound-library';
export const CATALOG_CDN_BASE = 'https://actions.google.com/sounds/v1';
export const CATALOG_CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
// ENTITY_HIGHLIGHT_DELAY_MS moved to UI_TIMING section
export const LLM_SUGGESTED_INTERVAL_SECONDS = 0;

/** Single delayed retry for the post-load mesh-face count (useAcousticLayerIsolation)
 *  when the first pass finds no faces; after it, the counts settle (zeros for
 *  line/point-only models). */
export const FACE_COUNT_FALLBACK_TIMEOUT_MS = 1500;

// Loading-overlay labels of a model upload.
export const MODEL_UPLOAD_LABELS = {
  UPLOADING: 'Uploading model',
  QUEUED: 'Waiting for the import',
  IMPORTING: 'Importing model',
  UPLOADING_PROJECT: 'Uploading project',
  IMPORTING_PROJECT: 'Importing project',
} as const;

// Opening an existing model (refresh / model switch): phased progress bar on the
// scene loading overlay. Fixed phases own a fixed slice of the bar; the loader
// span is split by LOADER_PHASE_WEIGHTS (the download gets the most).
export const MODEL_LOAD_PROGRESS = {
  FIXED_PHASE_RANGES: {
    project: [0, 0.03],
    preparing: [0.03, 0.1],
  },
  LOADER_SPAN: [0.1, 0.99],          // never reaches 100 % before the viewer is ready
  LOADER_PHASE_WEIGHTS: {
    downloading: 0.7,
    converting: 0.25,
    building: 0.05,
  },
  ELAPSED_SHOW_AFTER_MS: 3000,       // show the elapsed timer once a load feels slow
  ELAPSED_TICK_MS: 1000,
} as const;

export const MODEL_LOAD_PHASE_LABELS = {
  project: 'Loading project…',
  preparing: 'Preparing model…',
  downloading: 'Downloading model',
  converting: 'Converting geometry',
  building: 'Building scene…',
} as const;


// Model pill + version menu (bottom bar), version switching and update impact.
export const MODEL_VERSION = {
  /** Hover delay before the model pill shows its info card. */
  HOVER_CARD_DELAY_MS: 400,
  /** Max pill width; longer names are truncated with an ellipsis. */
  PILL_MAX_WIDTH_PX: 190,
  MENU_WIDTH_PX: 330,
  HOVER_CARD_WIDTH_PX: 280,
  /** Versions listed before "Show N older versions". */
  MENU_VISIBLE_VERSIONS: 3,
  /** Default change tolerance: changes at or below it never invalidate results. */
  DEFAULT_TOLERANCE: { distance_m: 0.05, angle_deg: 1, area_ratio: 0.02 },
  /** Tolerance editor bounds (mirrored by backend MODEL_VERSION_TOLERANCE_MAX_*). */
  TOLERANCE_LIMITS: { distance_cm: { min: 0, max: 500, step: 1 }, angle_deg: { min: 0, max: 45, step: 0.5 } },
  /** Acoustic-region rows above this count are grouped (by layer, else by change type). */
  REGION_GROUP_THRESHOLD: 10,
  /** Width of the material dropdowns in the review panel. */
  REVIEW_MATERIAL_SELECT_WIDTH_PX: 132,
  /** Versions kept per project: the next one removes the oldest (mirrors backend MODEL_VERSIONS_KEEP). */
  KEEP: 10,
} as const;

/** Joins the names in a layer's path (backend MODEL_LAYER_SEPARATOR). */
export const MODEL_LAYER_SEPARATOR = '/';

/** Units and up axis a project's file can be read with (backend MODEL_UNITS_TO_M, MODEL_UP_AXES). */
export const MODEL_IMPORT_OPTIONS = {
  UNITS: [
    { value: 'mm', label: 'Millimetres' },
    { value: 'cm', label: 'Centimetres' },
    { value: 'dm', label: 'Decimetres' },
    { value: 'm', label: 'Metres' },
    { value: 'km', label: 'Kilometres' },
    { value: 'um', label: 'Micrometres' },
    { value: 'in', label: 'Inches' },
    { value: 'ft', label: 'Feet' },
    { value: 'yd', label: 'Yards' },
    { value: 'mi', label: 'Miles' },
  ],
  UP_AXES: [
    { value: 'z', label: 'Z' },
    { value: 'y', label: 'Y' },
  ],
} as const;

/**
 * Import warnings by code: their name, and the remedy for a model opened later (backend MODEL_IMPORT_REMEDIES, which
 * the import itself sends along; the saved model only has the codes).
 */
export const MODEL_IMPORT_WARNINGS: Readonly<Record<string, { title: string; remedy: string } | undefined>> = {
  no_render_mesh: {
    title: 'No render mesh',
    remedy: 'In Rhino, set a viewport to Shaded and save (not Save Small), then upload again.',
  },
  partial_render_mesh: {
    title: 'Incomplete render mesh',
    remedy:
      'Some faces have no mesh and are missing. In Rhino, set a viewport to Shaded and save (not Save Small), then upload again.',
  },
  not_meshable: {
    title: 'Not readable from the file',
    remedy:
      'SubD objects and single surfaces cannot be read from the file: convert them to meshes in Rhino (command Mesh), then upload again.',
  },
  missing_block: {
    title: 'Block not in the file',
    remedy: 'A part of the block is not in the file. In Rhino, embed linked blocks, then upload again.',
  },
  empty_mesh: { title: 'Empty mesh', remedy: 'The object has no triangle with an area.' },
  invalid_vertices: { title: 'Invalid coordinates', remedy: 'Triangles with invalid coordinates were left out.' },
  materials_limited: {
    title: 'Too many render materials',
    remedy: 'Even with similar colours merged, the file has more different render materials than the viewer shows: these objects are grey.',
  },
};
/** Objects a group of the warnings panel lists before "Show all". */
export const MODEL_WARNINGS_VISIBLE_OBJECTS = 50;

// ============================================================================
// Sound Event Detection (SED) Configuration
// ============================================================================
export const SED_TOP_N_CLASSES = '100';
export const SED_MIN_CONFIDENCE = 0.05;

// ============================================================================
// UI Slider Configuration (Sound Overlays)
// ============================================================================

// Level slider of a sound (sound card, DAW track): dB(A) at 1 m from the source
export const UI_VOLUME_SLIDER = {
  MIN: LEVEL_DBA.MIN,   // At the minimum the sound is muted
  MAX: LEVEL_DBA.MAX,
  STEP: 1,
  UNIT: 'dB(A)',
  /** Label of a positioned sound's level, and of a global room tone (no origin, same level everywhere). */
  LABEL: 'Level at 1 m',
  ROOM_TONE_LABEL: 'Level in the room',
} as const;

// Variability (per-track jitter) Slider Settings
export const UI_VARIABILITY_SLIDER = {
  MIN: 0,            // Minimum variability in seconds
  MAX: 15,           // Maximum variability in seconds
  STEP: 0.5,         // Step size for variability adjustments
  LABEL: 'Variability (s)',
} as const;

// Interval Slider Settings
export const UI_INTERVAL_SLIDER = {
  MIN: 0,            // Minimum interval in seconds (0 = continuous loop)
  MAX: 300,          // Maximum interval in seconds (5 minutes)
  STEP: 0.1,         // Step size for interval adjustments (0.1 second increments)
  LABEL: 'Playback Interval (s)',
  LOOP_TEXT: 'Loop',
  MIN_LABEL: '0',
  MAX_LABEL: '300'
} as const;

// Impulse Response UI Configuration
export const IR_HOVER_LINE = {
  /** Show a line between source and receiver when hovering an IR in the library */
  ENABLED: true,
  OPACITY: 0.8,
  DASH_SIZE: 0.1,
  GAP_SIZE: 0.02,
} as const;

// Scenario preview visualization (3D viewer)
// Scenario-involved objects are colored light-primary via the FilteringExtension
// (same pipeline as the hover highlight); the dashed "parcours" of arrows between
// the objects in scenario order is drawn as THREE overlays, with each segment
// colored along the acoustic-material gradient by its order of appearance.
export const SCENARIO_PREVIEW = {
  /** Opacity of the dashed parcours lines and arrowheads */
  LINE_OPACITY: 0.9,
  /** Dash length of the parcours line (meters) */
  DASH_SIZE: 0.07,
  /** Gap length of the parcours line (meters) */
  GAP_SIZE: 0.05,
  /** Skip parcours segments shorter than this (meters) */
  MIN_SEGMENT_LENGTH: 0.01,
  /** Arrowhead radius as a fraction of the segment length */
  ARROW_RADIUS_FACTOR: 0.01,
  /** Minimum arrowhead radius (meters) */
  ARROW_MIN_RADIUS: 0.001,
  /** Maximum arrowhead radius (meters) */
  ARROW_MAX_RADIUS: 0.25,
  /** Arrowhead length as a multiple of its radius */
  ARROW_HEAD_LENGTH_FACTOR: 2.5,
  /** Label sprite for the first stop of a parcours */
  START_LABEL: 'Start',
  /** Label sprite for the last stop of a parcours */
  END_LABEL: 'End',
  /** Endpoints closer than this (meters) share one label — a single-stop parcours,
   *  a loop back to the start, or two scenarios meeting at the same object render
   *  a combined "Start / End" sprite instead of two overlapping ones. */
  LABEL_OVERLAP_THRESHOLD: 0.25,
  /** Label floats above its anchor by this multiple of its own world height
   *  (along the camera-up axis) so it clears the arrow endpoint / object center. */
  LABEL_UP_OFFSET_FACTOR: 0.8,
} as const;

// IR low-energy detection threshold
// If the average of all channel peak amplitudes is below this value (pk < 0.01,
// i.e. ~ -40 dBFS and quieter — including near-silent IRs whose pk reads as large
// negative dB such as -89.9 dB), the IR is flagged as low energy.
export const IR_LOW_ENERGY_THRESHOLD = 0.01;

// Impulse Response Processing Constants
export const IMPULSE_RESPONSE = {
  // Fade-in length in samples to prevent clicks
  FADE_IN_SAMPLES: 64,

  // Maximum supported channels
  MAX_CHANNELS: 16,  // Changed from 2 to 16 to support TOA

  // Most channels the browser's decodeAudioData keeps (Chrome drops the rest, Firefox fails).
  // WAVs with more channels (2nd/3rd-order ambisonic IRs) are parsed in JS (wav-multichannel.ts).
  NATIVE_DECODE_MAX_CHANNELS: 8,

  // Fixed gain multiplier for ambisonic IRs (used by legacy processImpulseResponse)
  // AmbisonicIRMode bypasses this — passes IR data through unmodified
  AMBISONIC_IR_GAIN_MULTIPLIER: 1,

  // Linear IR-gain (peak-offset) control for the import-irs card.
  // The slider value is added to each IR's peak in the [-1, 1] amplitude domain:
  // peak + offset reaches 1.0 => clip, reaches 0.0 => mute.
  GAIN_OFFSET_MIN: -1,
  GAIN_OFFSET_MAX: 1,
  GAIN_OFFSET_STEP: 0.01,
  GAIN_OFFSET_DEFAULT: 0
} as const;

// ============================================================================
// Web Audio Engine Configuration
// ============================================================================

/**
 * Global audio sample rate for the entire application — the ONE frontend
 * source of truth (mirror of backend `config/constants.py` AUDIO_SAMPLE_RATE).
 *
 * Controls the AudioContext rate (decoded buffers, HRTF data and impulse
 * responses are resampled to it), the impact-sound synthesis rate, and the
 * ElevenLabs PCM output format (`pcm_<rate>`).
 */
export const AUDIO_SAMPLE_RATE = 48000

// ============================================================================
// Ambisonic Audio Configuration
// ============================================================================
export const AMBISONIC = {
  // Ambisonic orders
  ORDER: {
    FOA: 1,  // First Order Ambisonics (4 channels)
    SOA: 2,  // Second Order Ambisonics (9 channels)
    TOA: 3   // Third Order Ambisonics (16 channels)
  } as const,

  // Channel counts
  CHANNELS: {
    FOA: 4,   // 1st order: W, Y, Z, X (ACN ordering, AmbiX standard)
    SOA: 9,   // 2nd order: (order+1)^2 channels
    TOA: 16   // 3rd order: (order+1)^2 channels
  } as const,

  // ACN channel ordering (JSAmbisonics default)
  ACN_ORDERING: true as const,

  // Normalization: SN3D (AmbiX standard from pyroomacoustics — Omnitone uses SN3D natively)
  NORMALIZATION: 'SN3D' as const,

  // Front direction for ambisonic decoding (constant -Z axis in Three.js)
  FRONT_DIRECTION: { x: 0, y: 0, z: -1 } as const,
} as const;

// ============================================================================
// Ambisonic Send (multichannel B-format output to Dante / a DAW)
// ============================================================================
export const AMBISONIC_SEND = {
  // Send order → (order+1)² discrete ACN/SN3D (AmbiX) channels. Third order
  // (16 ch) for the dome; first order (4 ch) fits devices limited to < 16 ch
  // (e.g. a Windows virtual cable for home tests). Lower-order modes are
  // zero-padded and higher-order ones truncated, so the patch never changes.
  DEFAULT_ORDER: AMBISONIC.ORDER.TOA,
  ORDER_OPTIONS: [
    { order: AMBISONIC.ORDER.TOA, label: '3rd order · 16 ch' },
    { order: AMBISONIC.ORDER.SOA, label: '2nd order · 9 ch' },
    { order: AMBISONIC.ORDER.FOA, label: '1st order · 4 ch' },
  ],

  // Crossfade window when the send moves from one mode's tap to the next
  // (matches the mode-transition crossfade).
  TAP_CROSSFADE_SEC: 0.08,

  // Time constant for master-volume changes on the send output.
  VOLUME_RAMP_SEC: 0.02,

  // Rotate the sent field with the in-app listener (camera) by default.
  DEFAULT_ROTATE_WITH_LISTENER: true,

  // Device labels of Dante Virtual Soundcard endpoints. On Windows (WDM) DVS
  // exposes 8 separate stereo devices ("DVS Transmit 1-2", …), never one 16-ch device.
  DANTE_LABEL_PATTERN: /dante|dvs/i,

  // Local ASIO bridge (scripts/ambisonic_bridge): the browser streams the send
  // over a localhost WebSocket to a helper that plays it to an ASIO device
  // (DVS in ASIO mode) — the Windows route to 16 aligned Dante channels.
  BRIDGE: {
    DEFAULT_URL: 'ws://127.0.0.1:8765',
    WORKLET_URL: '/assets/worklets/ambisonic-capture-processor.js',
    PROCESSOR_NAME: 'ambisonic-capture-processor',
    // Frames per WebSocket message (~10.7 ms at 48 kHz).
    FRAMES_PER_MESSAGE: 512,
    RECONNECT_MS: 2000,
    // Drop chunks instead of queueing when the socket backs up (~0.5 s of 16 ch).
    MAX_BUFFERED_BYTES: 1_600_000,
  },
} as const;

// ============================================================================
// Global (non-spatial) sources — background beds in the DAW mix
// ============================================================================
export const GLOBAL_SOURCE = {
  // Default of each background card's "Room tone (no origin)" toggle (config.global_playback
  // unset). Off: a background sound with an origin (grille, window, machine) is a positioned
  // source; only room tone without one plays global, at its level in the room (dB(A)).
  DEFAULT_ENABLED: false,

  // A global source is encoded omnidirectionally (W channel only) with no
  // distance attenuation. W-only decodes ~2–6 dB quieter than a point source, so
  // W gets this gain per ambisonic order: it makes the omni source as loud as a
  // point source at the 1 m reference distance with the same fader setting,
  // averaged over all directions (diffuse-field energy). Derived from Omnitone's
  // built-in HRIRs, per ear: sqrt(Σₙ Σₘ ‖h_nm‖² / (2n+1) / ‖h_W‖²).
  OMNI_LEVEL_GAIN: { 1: 1.297, 2: 1.992, 3: 2.033 } as Readonly<Record<1 | 2 | 3, number>>,

  // Resonance Audio source width for an omnidirectional source. Resonance
  // applies its own energy compensation at full width (W × 2.397 at 3rd order).
  RESONANCE_SOURCE_WIDTH_DEG: 360,
  RESONANCE_POINT_SOURCE_WIDTH_DEG: 0,
} as const;

/**
 * Lombard raise of speech (lib/acoustics/lombard.ts): talkers raise their voice over
 * background noise. Raise = clamp(SLOPE_DB_PER_DB × (L_bg − ONSET_DBA), 0, MAX_RAISE_DB),
 * L_bg = dB(A) of the continuous background sources at the talker. The slope is the
 * commonly cited ≈0.5 dB per dB of noise above an onset of about 45 dB(A) (Lazarus 1986,
 * Applied Acoustics 19; ISO 9921:2003 Annex A). Only speech of normal or raised effort
 * (`OrchestrateEntry.effort`, backend SPEECH_EFFORT_LEVELS_DBA keys) is raised: a whisper
 * or a shout already has its effort.
 */
export const LOMBARD = {
  ONSET_DBA: 45,
  SLOPE_DB_PER_DB: 0.5,
  MAX_RAISE_DB: 12,
  /** Free-field point source: 20·log10(d) loss beyond this distance (m). */
  REFERENCE_DISTANCE_M: 1,
  /** A crowd murmur point stands for people spread around, never one in the talker's mouth: typical spacing to the nearest silent group (m). */
  CROWD_MIN_DISTANCE_M: 3,
  EFFORTS: ['normal', 'raised'],
} as const;

/**
 * Live STI and SPL at the listeners (lib/acoustics/speech-metrics.ts). The STI terms mirror the
 * backend's utils/room_acoustics/sti.py value for value (IEC 60268-16:2020 Annex A); both pass
 * the shared vectors of backend/tests/fixtures/room_acoustics/sti_vectors.json.
 */
export const SPEECH_METRICS = {
  /** Octave bands (Hz) of every per-band value: pair `speech_transfer`, `level_profile.octave_db`. */
  BANDS_HZ: [125, 250, 500, 1000, 2000, 4000, 8000],
  /** A-weighting at the nominal octave centres, dB (IEC 61672-1:2013 Table 3). */
  A_WEIGHTING_DB: [-16.1, -8.6, -3.2, 0, 1.2, 1.0, -1.1],
  /** Modulation frequencies per band of an MTF (IEC 60268-16:2020: 0.63 Hz – 12.5 Hz, 1/3 octaves). */
  MODULATION_FREQUENCY_COUNT: 14,
  /** Table A.1: male speech octave weights alpha (125 Hz – 8 kHz). */
  MALE_ALPHA: [0.085, 0.127, 0.230, 0.233, 0.309, 0.224, 0.173],
  /** Table A.1: male redundancy factors beta between adjacent bands. */
  MALE_BETA: [0.085, 0.078, 0.065, 0.011, 0.047, 0.095],
  /**
   * Table A.2: level-dependent auditory masking, `[upper bound of the level of band k-1 (dB), slope,
   * offset]`: the masking level of band k is `slope × L(k-1) + offset` in the first range holding L(k-1).
   */
  MASKING_LEVEL_PIECES: [[63, 0.5, -65], [67, 1.8, -146.9], [100, 0.5, -59.8], [Infinity, 0, -10]],
  /** Table A.3: absolute speech reception threshold per octave band, dB SPL. */
  RECEPTION_THRESHOLD_DB: [46, 27, 12, 6.5, 7.5, 8, 12],
  /** A.2.1: the effective signal-to-noise ratio is clipped to ± this (dB). */
  SNR_LIMIT_DB: 15,
  /** Digits the listener block and the heatmap show. */
  DIGITS: { STI: 2, SPL: 0 },
} as const;

/**
 * "Set level for a room target" on a positioned background card (lib/acoustics/speech-metrics.ts
 * `levelForRoomTarget`): the level at 1 m that gives this mean dB(A) over the active run's
 * listeners. The default is a quiet office or classroom: noise rating NR 30, about 35 dB(A).
 */
export const ROOM_TARGET_LEVEL = {
  DEFAULT_DBA: 35,
  MIN_DBA: 20,
  MAX_DBA: 80,
  HINT: 'NR 30 ≈ 35 dB(A)',
} as const;

// ============================================================================
// Audio Control Constants
// ============================================================================
export const AUDIO_CONTROL = {
  // Volume limits (linear gain values)
  SOURCE_VOLUME: {
    MIN: 0.0,
    // A sound may play up to LEVEL_DBA.MAX_GAIN_OVER_BASE_DB over its file (calibrated-level.ts).
    MAX: 10 ** (LEVEL_DBA.MAX_GAIN_OVER_BASE_DB / 20),
  },
  
  // Master volume limits (linear gain values)
  MASTER_VOLUME: {
    MIN: 0.0,
    MAX: 1.0,   // Unity gain maximum
    RESET: 0.8, // Value restored by "unmute" / slider double-click
  },

  // Time constant of the scene listening-gain ramp (AudioOrchestrator.setListeningGainDb)
  LISTENING_GAIN_RAMP_SEC: 0.02,
  
  // Master-bus safety limiter (DynamicsCompressorNode, live playback) — also the
  // ceiling of the export's post-render limiter. Every file is loudness-calibrated
  // to one anchor (backend utils/loudness.py) and each sound's dB slider is a pure
  // offset from it; the limiter only catches the overs of the summed mix, so it
  // sits just under full scale instead of compressing everything above -6 dB
  // (which flattened the mix and made raising a slider barely audible).
  LIMITER: {
    THRESHOLD_DB: -1.0,    // Ceiling: only peaks of the summed mix are touched
    KNEE_DB: 0.0,          // Hard knee for brick-wall limiting
    RATIO: 20.0,           // High compression ratio for limiting effect
    ATTACK_SEC: 0.0,       // Instant attack (0ms)
    RELEASE_SEC: 0.1,      // Moderate release (100ms) to avoid pumping
    EXPORT_RELEASE_SEC: 0.1, // Post-render limiter release (exporter)
  },
  
  // Default gain values
  DEFAULTS: {
    UNITY_GAIN: 1.0,       // Standard unity gain
    MUTED_GAIN: 0.0,       // Fully muted
    UNMUTED_GAIN: 1.0,     // Unmuted state
  }
} as const;

/** Dry-track download: 16-bit FLAC at the encoder's highest compression. */
export const DRY_STEM_EXPORT = {
  BIT_DEPTH: 16,
  FLAC_COMPRESSION_LEVEL: 8,
  /** Samples encoded between yields so a long timeline does not freeze the page. */
  ENCODE_CHUNK_SAMPLES: 48_000,
} as const;

// ============================================================================
// Foley FX Editor
// ============================================================================
export const SOUND_FX = {
  BYPASS_RAMP_SEC: 0.025,
  REBUILD_DUCK_SEC: 0.02,
  /** Fade used when swapping the previewed source (original ↔ processed) while playing. */
  SWITCH_XFADE_SEC: 0.14,
  /** Web Audio feedback loops have a 128-sample floor. */
  MIN_DELAY_SAMPLES: 128,
  DISPLAY_RENDER_SAMPLE_RATE: 8000,
  DISPLAY_RENDER_DEBOUNCE_MS: 200,
  WORKLET_URL: '/assets/worklets/fx-dynamics-processor.js',
  PITCH_WORKLET_URL: '/assets/worklets/fx-pitch-processor.js',
  PITCH_GRAIN_SEC: 0.03,
  EQ_FFT_BINS: 1024,
  /** Output meter scale (dBFS) and clip detection. */
  METER_MIN_DB: -60,
  METER_MAX_DB: 6,
  METER_CLIP_LINEAR: 0.999,
  /** Backend noise-reduction strength (noisereduce prop_decrease) bounds. */
  NOISE_REDUCTION_DEFAULT: 0.8,
  NOISE_REDUCTION_MIN: 0,
  NOISE_REDUCTION_MAX: 1,
  NOISE_REDUCTION_STEP: 0.01,
} as const;

// ============================================================================
// Audio Output Device Constants
// ============================================================================
export const AUDIO_OUTPUT = {
  // Sentinel value for the system default output device. Translated to ''
  // when passed to AudioContext.setSinkId().
  DEFAULT_DEVICE_ID: 'default',
} as const;

// ============================================================================
// Resonance Audio Configuration
// ============================================================================
export const RESONANCE_AUDIO = {
  // Default ambisonic order for Resonance Audio scene
  DEFAULT_AMBISONIC_ORDER: 1, // 1st order (4 channels)

  // resonance-audio npm package version (see package.json) — single source of
  // truth for the Resonance Audio card's "version" line.
  VERSION: '1.0.0',

  /** Smallest accepted room axis (m) — guards against a degenerate box. */
  MIN_ROOM_EXTENT: 1,

  /** Gain-ramp duration when a source moves between rooms (seconds). */
  ROOM_CROSSFADE_S: 0.03,

  /**
   * Each powered ShoeBox runs its own third-order binaural renderer + reverb.
   * Powering past this is refused with a toast.
   */
  MAX_ACTIVE_ROOMS: 4,
  
  // Default room dimensions (meters)
  DEFAULT_ROOM_DIMENSIONS: {
    width: 10,   // X dimension
    height: 3,   // Y dimension (typical room height)
    depth: 10    // Z dimension
  },
  
  // Default room materials (Resonance Audio material names)
  // See: https://resonance-audio.github.io/resonance-audio/reference/web/Utils.html#.ROOM_MATERIAL_COEFFICIENTS
  DEFAULT_ROOM_MATERIALS: {
    left: 'brick-bare',
    right: 'brick-bare',
    front: 'brick-bare',
    back: 'brick-bare',
    down: 'parquet-on-concrete',
    up: 'acoustic-ceiling-tiles'
  },
  
  // Available room materials (from Resonance Audio library)
  ROOM_MATERIALS: {
    // Hard surfaces (high reflection)
    TRANSPARENT: 'transparent',
    ACOUSTIC_CEILING_TILES: 'acoustic-ceiling-tiles',
    BRICK_BARE: 'brick-bare',
    BRICK_PAINTED: 'brick-painted',
    CONCRETE_BLOCK_COARSE: 'concrete-block-coarse',
    CONCRETE_BLOCK_PAINTED: 'concrete-block-painted',
    CURTAIN_HEAVY: 'curtain-heavy',
    FIBER_GLASS_INSULATION: 'fiber-glass-insulation',
    GLASS_THIN: 'glass-thin',
    GLASS_THICK: 'glass-thick',
    GRASS: 'grass',
    LINOLEUM_ON_CONCRETE: 'linoleum-on-concrete',
    MARBLE: 'marble',
    METAL: 'metal',
    PARQUET_ON_CONCRETE: 'parquet-on-concrete',
    PLASTER_ROUGH: 'plaster-rough',
    PLASTER_SMOOTH: 'plaster-smooth',
    PLYWOOD_PANEL: 'plywood-panel',
    POLISHED_CONCRETE_OR_TILE: 'polished-concrete-or-tile',
    SHEET_ROCK: 'sheet-rock',
    WATER_OR_ICE_SURFACE: 'water-or-ice-surface',
    WOOD_CEILING: 'wood-ceiling',
    WOOD_PANEL: 'wood-panel',
    // Soft surfaces (low reflection, high absorption)
    UNIFORM: 'uniform'
  },
  
  // Material absorption coefficients (from Resonance Audio source code)
  // Average across frequency bands (31.25Hz to 8000Hz)
  MATERIAL_ABSORPTION: {
    'transparent': 1.0,
    'acoustic-ceiling-tiles': 0.775,
    'brick-bare': 0.045,
    'brick-painted': 0.018,
    'concrete-block-coarse': 0.361,
    'concrete-block-painted': 0.088,
    'curtain-heavy': 0.426,
    'fiber-glass-insulation': 0.738,
    'glass-thin': 0.085,
    'glass-thick': 0.196,
    'grass': 0.394,
    'linoleum-on-concrete': 0.026,
    'marble': 0.013,
    'metal': 0.049,
    'parquet-on-concrete': 0.054,
    'plaster-rough': 0.032,
    'plaster-smooth': 0.029,
    'plywood-panel': 0.215,
    'polished-concrete-or-tile': 0.015,
    'sheet-rock': 0.151,
    'water-or-ice-surface': 0.017,
    'wood-ceiling': 0.107,
    'wood-panel': 0.193,
    'uniform': 0.5
  } as Record<string, number>,

  
  // Source configuration defaults
  DEFAULT_ROLLOFF: 'logarithmic', // Most natural sounding
  DEFAULT_MIN_DISTANCE: 1,        // Meters
  DEFAULT_MAX_DISTANCE: 50,       // Meters
  DEFAULT_DIRECTIVITY_PATTERN: 0, // Omnidirectional
  DEFAULT_DIRECTIVITY_SHARPNESS: 0.5,
  
  // Distance models
  DISTANCE_MODELS: {
    LOGARITHMIC: 'logarithmic',
    LINEAR: 'linear',
    NONE: 'none'
  },
  
  // Bounding Box Visualization
  BOUNDING_BOX: {
    WIREFRAME_WIDTH: 8,
    
    // Face plane opacity
    FACE_BASE_OPACITY: 0.4,
    FACE_ABSORPTION_OPACITY_SCALE: 0, // Additional opacity based on absorption
    
    // Render order (higher = rendered later/on top)
    WIREFRAME_RENDER_ORDER: 5,
    FACE_RENDER_ORDER: 2,
    
    // Gumball arrow geometry (one double-headed arrow per face, at unit scale)
    GUMBALL_BODY_RADIUS: 0.04,
    GUMBALL_BODY_LENGTH: 0.8,
    GUMBALL_HEAD_RADIUS: 0.15,
    GUMBALL_HEAD_HEIGHT: 0.25,
    GUMBALL_HIT_RADIUS: 0.5,    // Invisible click target radius
    GUMBALL_HIT_LENGTH: 1.5,    // Invisible click target length
    
    // Extra local-units clearance between the arrow tip and the face-label text,
    // so the label sits clearly on top of the arrow instead of inside it. The
    // label is a child of the (screen-space scaled) gumball group, so this offset
    // keeps a constant screen-space gap above the arrow at any zoom.
    GUMBALL_LABEL_CLEARANCE: 0.15,
    
    // Screen-space scaling: arrow world half-length = distance * SCREEN_SPACE_SIZE
    // keeps the arrows a constant apparent size at any zoom (same pattern as
    // sound spheres / receivers). Scale factor = (distance * SIZE) / BASE_HALF_LENGTH.
    GUMBALL_SCREEN_SPACE_SIZE: 0.05,
    GUMBALL_BASE_HALF_LENGTH: 0.75,
    GUMBALL_MIN_SCALE: 0.2,
    GUMBALL_MAX_SCALE: 8,
    
    // Live dimension readout (shown in the middle of the bounding box while a
    // gumball arrow is dragged). World-space offset applied along the drag axis
    // so the readout sits just inside the box instead of on its wireframe.
    DIMENSION_READOUT_AXIS_OFFSET: 0.3,
    
    // Auto bounding box from sound sources (when no geometry)
    AUTO_BBOX_THRESHOLD: 2.0, // Meters to add on each side of sound sources
    AUTO_BBOX_MIN_SIZE: 5.0    // Minimum dimension for auto bounding box
  }
} as const;

// ============================================================================
// Audio Visualization Configuration
// ============================================================================
export const AUDIO_VISUALIZATION = {
  // Enable/disable waveform display globally
  ENABLE_WAVEFORM_DISPLAY: true,

  // Number of waveform points to visualize (affects performance/detail trade-off)
  WAVEFORM_POINTS: 800,

  // Canvas dimensions for IR hover waveform overlay
  WAVEFORM_WIDTH: 304,
  WAVEFORM_HEIGHT: 144,
  /** Default height per channel row of a higher-order (9/16-channel) IR preview (CSS px) */
  WAVEFORM_ROW_HEIGHT: 22,
  /** Tallest default IR preview waveform (CSS px) */
  WAVEFORM_MAX_HEIGHT: 640,

  /** Axis padding inside the waveform canvas (CSS px) */
  AXIS: {
    PAD_LEFT: 4,
    PAD_RIGHT: 4,
    PAD_TOP: 18,
    PAD_BOTTOM: 14,
    PK_GAP: 6,
  },

  /** Frequency-response view of the IR preview panel */
  FREQUENCY_RESPONSE: {
    MIN_HZ: 20,
    MAX_HZ: 20000,
    POINTS: 300,
    /** Fractional-octave smoothing width (1/6 octave) */
    SMOOTHING_OCTAVES: 1 / 6,
    MIN_FFT_SIZE: 4096,
    /** IRs longer than this many samples are truncated before the FFT */
    MAX_FFT_SIZE: 1 << 18,
    /** Channels overlaid in the plot (W, Y, Z, X for FOA) */
    MAX_CHANNELS: 4,
    /** Visible dB span below the loudest point */
    DB_RANGE: 60,
    DB_STEP: 10,
  },
} as const;

/** Result charts (BandChart, ResponsePlot): hand-built SVG; sizes in CSS px. */
export const CHART = {
  /** Room around the data layer for tick labels and the unit caption */
  PAD: { LEFT: 34, RIGHT: 6, TOP: 12, BOTTOM: 18 },
  /** Most ticks an axis shows (the nice-tick search never exceeds it) */
  MAX_TICKS: 5,
  /** Height of the readout row above a plot */
  READOUT_HEIGHT: 16,
  /** Height of the BandChart plot */
  BAND_PLOT_HEIGHT: 120,
  /** Default height of the ResponsePlot plot when its parent does not fill it */
  RESPONSE_PLOT_HEIGHT: 110,
  /** Bars stay at least this wide so the series colour reads (design system, series-1 on dark) */
  MIN_BAR_WIDTH: 8,
  MAX_BAR_WIDTH: 22,
  /** Gap between the bars of one band group */
  BAR_GAP: 1,
  /** Share of a band's cell the bar group may fill */
  GROUP_FILL: 0.8,
  /** Floor of the energy decay curve (dB re the start of the response) */
  DECAY_FLOOR_DB: -80,
  /** The decay axis spans at least this far (dB), and further when the data reaches lower */
  DECAY_AXIS_DB: -60,
  /** Keyboard crosshair step: a Shift step moves this many columns */
  CROSSHAIR_FAST_STEP: 10,
} as const;

/** Comparing simulation cards in the band chart (right-click a simulated card). */
export const BAND_CHART = {
  /** Most other cards drawn next to the card in focus (4 series in all) */
  MAX_COMPARED: 3,
  MENU_LABEL: 'Compare with other simulation(s)',
  MENU_NONE: 'No other simulated card',
  /** Side of the square tile the bar texture of series 3 and 4 repeats (CSS px) */
  TEXTURE_TILE: 4,
  /** Hover text and accessible name of a legend entry's remove button (the card name follows) */
  REMOVE_LABEL: 'Stop comparing with',
} as const;

/** Pinned (click-to-open) impulse-response preview panel */
export const IR_PREVIEW_PANEL = {
  /** Estimated height used to place and clamp the panel before it is measured */
  ESTIMATED_HEIGHT: 260,
  HEADER_HEIGHT: 40,
  /** Metrics table under the graph, collapsed (title + header row + single numbers) */
  METRICS_HEIGHT: 80,
  /** Height the metrics table gains when expanded: its 7 octave-band rows (140) or the band chart (160), whichever view is shown */
  METRICS_BANDS_HEIGHT: 160,
  MIN_WIDTH: 240,
  MIN_HEIGHT: 150,
  /** Gap kept to the sidebar when the panel first opens */
  SIDEBAR_GAP: 16,
  MARGIN: 8,
} as const;

// ============================================================================
// Send scenes to another model (model pill menu → SendScenesModal)
// ============================================================================
export const SCENE_TRANSFER = {
  MENU_LABEL: 'Send scenes to another project…',
  MENU_HINT: 'Copy sound scenes into one of your projects',
  TITLE: 'Send scenes to another project',
  SCENES_LABEL: 'Scenes',
  TARGET_LABEL: 'Target project',
  KEEP_POSITIONS_LABEL: 'Keep sound positions',
  KEEP_POSITIONS_HINT: 'Off: sounds are placed in front of the camera in the target project.',
  FOOTNOTE: 'Saves this project first · object links are not kept · simulations, receivers and IRs stay here.',
  STILL_GENERATING: 'Still generating',
  NO_TARGETS: 'You have no other project.',
  SEND: 'Send',
  SENDING: 'Sending…',
  CANCEL: 'Cancel',
  OPEN_PROJECT: 'Open project',
  SAVE_FAILED: 'Could not save this project, so its scenes were not sent.',
  /** Max height (px) of each scrollable list in the dialog. */
  LIST_MAX_HEIGHT_PX: 180,
} as const;

/**
 * Default accent colour stored as the ground-grid colour (the `<input type="color">` picker needs a
 * literal hex, so it cannot be read from the token at runtime).
 */
export const DEFAULT_ACCENT_COLOR_HEX = '#002aff'; // must match --color-primary in globals.css
/** Display colour of a material id that is not in the material list (data default, not a theme token). */
export const UNKNOWN_MATERIAL_COLOR_HEX = '#808080';
/** Original grey ground-grid default; profiles still holding it are migrated to the accent default. */
export const LEGACY_GROUND_GRID_COLOR_HEX = '#888888';

/** Minimum world extent (m) of a model's ground grid, before the extent fraction. */
export const GROUND_GRID_MIN_EXTENT = 10;
/** Model ground grid half-extent = max(modelWidth, modelDepth, MIN_EXTENT) × this. */
export const GROUND_GRID_EXTENT_FRACTION = 0.5;
/** Home stage (no model loaded): a small, empty ground grid to start from. */
export const HOME_STAGE = {
  /** The grid is GRID_SIZE_M × GRID_SIZE_M, centred on the origin. */
  GRID_SIZE_M: 6,
  GRID_SPACING_M: 0.5,
  /** Default / reset camera frames the grid scaled by this margin. */
  CAMERA_MARGIN: 1.4,
  /** px between the scene bottom bar and the home start prompt / panel. */
  PROMPT_BOTTOM_GAP: 28,
  /** Duration of the reduce animation (panel shrinks into the "+" button). */
  REDUCE_ANIMATION_MS: 380,
  /** Slow idle spin of the camera around the grid centre; stops for good on a manual orbit. */
  AUTO_ROTATE: {
    /** Azimuth speed in rad/s (0.05 ≈ 3°/s, one turn every ~2 min). */
    SPEED_RAD_PER_S: 0.05,
    /** Pointer travel (px) after pointerdown on the canvas that counts as a manual orbit. */
    ORBIT_DRAG_THRESHOLD_PX: 4,
    /** Longest frame gap (ms) integrated in one step, so a background-tab resume doesn't jump. */
    MAX_FRAME_DELTA_MS: 100,
  },
} as const;

// Camera
export const CAMERA_CONFIG = {
  FOV_DEGREES: 75,
  NEAR_PLANE: 0.1,
  FAR_PLANE: 1000,
  INIT_X: 15,
  INIT_Y: 10,
  INIT_Z: 15,
  FRAME_MULTIPLIER: 0.95,
  /**
   * Upper bound (m) on the Speckle viewer's near clipping plane. The EMPIRIC near plane is
   * ~1% of the scene's largest dimension, so a 300 m model clips everything within ~3 m of
   * the camera. Lower values cost depth precision (no logarithmic depth buffer).
   */
  SPECKLE_MAX_NEAR_PLANE: 0.1,
} as const;

// First-person focal-length control (mouse wheel over the 3D canvas).
// Focal length is expressed in millimetres on a 35 mm film gauge (THREE default).
// Scroll is multiplicative (deltaY · SCROLL_SENSITIVITY exponent) so each notch is
// an even zoom step across the range, independent of frame rate.
export const FPS_FOCAL = {
  MIN_MM: 12,
  MAX_MM: 200,
  SCROLL_SENSITIVITY: 0.0015,
  /** Direct localStorage key — camera preferences bypass Zustand persist (AGENTS Rule 6). */
  STORAGE_KEY: 'soundisblue-fps-focal-mm',
} as const;

// Sound Spheres
export const SOUND_SPHERE = {
  RADIUS_MULTIPLIER: 0.3,
  WIDTH_SEGMENTS: 32,
  HEIGHT_SEGMENTS: 32,
  EMISSIVE_INTENSITY: 0.7,
  ROUGHNESS: 0.3,
  METALNESS: 0.1,
  OPACITY: 0.5,
  TRANSPARENT: true,
  /** Sphere opacity when its sound card (or one of its variants) is muted. */
  MUTED_OPACITY: 0.25,
  /** Normal (non-muted) sphere opacity in light/default mode. */
  BASE_OPACITY: 0.75,
  /** Pre-generation placeholder sphere opacity — same look as generated, slightly dimmer. */
  PENDING_OPACITY: 0.40,
  // Rendering order (always on top, same as receivers)
  RENDER_ORDER: 999,
  DEPTH_TEST: false,
  DEPTH_WRITE: false,
  /** World radius = distance * SCREEN_SPACE_SIZE — keeps constant apparent size at all zoom levels */
  SCREEN_SPACE_SIZE: 0.03,
  /** Minimum scale factor (prevents objects from vanishing when very close) */
  MIN_SCALE: 0.8,
  /** Maximum scale factor (prevents objects from becoming huge when far away) */
  MAX_SCALE: 10,
} as const;

// Source Level Metering (realtime audio-reactive visuals)
export const AUDIO_LEVEL = {
  /** Analyser window size — small is enough for RMS and cheap to read. */
  FFT_SIZE: 256,
  /** Linear scale applied to RMS before clamping to 0..1. */
  RMS_SCALE: 3.5,
  /** Smoothing factor when the level rises (0..1, higher = snappier). */
  ATTACK: 0.5,
  /** Smoothing factor when the level falls (lower = slower trail-off). */
  RELEASE: 0.12,
  /** Below this scaled level the source is treated as silent. */
  SILENCE_THRESHOLD: 0.01,
} as const;

// Low-output helper hints (hooks/useLowOutputHints.ts, lib/audio/utils/low-output-diagnosis.ts)
export const LOW_OUTPUT_HINT = {
  /** Master output analyser window (~43 ms at 48 kHz). */
  FFT_SIZE: 2048,
  /** How often the master output is sampled while playing. */
  POLL_MS: 250,
  /** Time constant of the output power average (smooths transients between clips). */
  AVERAGE_WINDOW_MS: 1500,
  /** Averaged output (RMS dBFS, post-limiter) below this counts as "too quiet". */
  LOW_OUTPUT_DBFS: -42,
  /** Output must rise above this to clear the hint (hysteresis against flicker). */
  RECOVER_OUTPUT_DBFS: -36,
  /** Output must stay low this long before a hint appears. */
  SUSTAIN_MS: 2000,
  /** Output is only diagnosed during this window after Play is pressed (not the whole playback). */
  CHECK_WINDOW_MS: 6000,
  /** A shown hint auto-hides after this long. */
  DISPLAY_MS: 8000,
  /** Master volume at or below this is reported as muted/low. */
  MASTER_LOW: 0.1,
  /** Post-fader source level (SourceLevelMeter 0..1 scale) below this is a quiet track. */
  SOURCE_QUIET_LEVEL: 0.03,
  /** Listener further than this from the nearest playing sound (6DOF modes) is "too far". */
  FAR_DISTANCE_M: 12,
  /** Camera distance from the sound after the "Move closer" action. */
  FLY_TO_DISTANCE_M: 3,
  /** Effective IR broadband gain (W-channel L2 × norm × IR gain) below this is "quiet IR". */
  LOW_IR_GAIN_DB: -30,
} as const;

// Receiver Configuration
export const RECEIVER_CONFIG = {
  CUBE_SIZE_MULTIPLIER: 0.3,
  PREVIEW_SIZE_MULTIPLIER: 0.3,
  DEFAULT_EAR_HEIGHT_METERS: 1.6,
  EMISSIVE_INTENSITY: 0.3,
  ROUGHNESS: 0.3,
  METALNESS: 0.7,
  PREVIEW_OPACITY: 0.5,
  /** Distance in front of the camera to place a new receiver (meters) */
  CAMERA_PLACEMENT_DISTANCE_M: 3,
  /** World half-size = distance * SCREEN_SPACE_SIZE — keeps constant apparent size at all zoom levels */
  SCREEN_SPACE_SIZE: 0.03,
  /** Minimum scale factor (prevents objects from vanishing when very close) */
  MIN_SCALE: 0.5,
  /** Maximum scale factor (prevents objects from becoming huge when far away) */
  MAX_SCALE: 10,
  /** Mesh + label opacity of a listener hidden for simulation (faint in the viewer). */
  HIDDEN_FOR_SIMULATION_OPACITY: 0.3,
} as const;

/**
 * The heatmap plane and the selected grid point. The plane is drawn by the UNDERLAY pass
 * (lib/three/speckle-occlusion-pass.ts) without depth test, so the model never hides it, right before the
 * occludable pass: sounds, listeners and grid points draw on top of it. The selected grid point is drawn
 * again in blue (lib/three/grid-point-selection.ts), a hair larger so it covers the point.
 */
export const GRID_POINT_DISPLAY = {
  /** three.js layer of the UNDERLAY pass, outside Speckle's ObjectLayers (0–14) and OCCLUSION_GHOST.LAYER. */
  UNDERLAY_LAYER: 21,
  GRADIENT_MAP_RENDER_ORDER: 100,
  SELECTION_RENDER_ORDER: 105,
  SELECTION_SCALE: 1.04,
  SELECTION_COLOR_VAR: '--color-primary',
} as const;

/**
 * Occlusion ghosts (lib/three/occlusion-ghost.ts): the faint copy of a sound
 * sphere / listener drawn only where the model hides it. Its opacity is the
 * parent's current opacity times the ratio, so faded objects fade further.
 */
export const OCCLUSION_GHOST = {
  /** Sound spheres: 0.75 in view → ~0.22 behind a wall. */
  SOUND_OPACITY_RATIO: 0.3,
  /** Listeners and grid listeners: opaque in view → 0.3 behind a wall. */
  LISTENER_OPACITY_RATIO: 0.3,
  /** Drawn right after its parent, so the parent's depth is already written. */
  RENDER_ORDER_OFFSET: 1,
  /**
   * three.js layer of occludable objects and their ghosts, drawn by the
   * occludable pass (lib/three/speckle-occlusion-pass.ts) before Speckle clears
   * depth for the OVERLAY layer (4). Outside Speckle's ObjectLayers (0–14).
   */
  LAYER: 20,
} as const;

// Object Label Sprites (shown above sound spheres and receivers)
export const OBJECT_LABEL = {
  FONT_SIZE: 14,
  PADDING_H: 10,
  PADDING_V: 6,
  BORDER_RADIUS: 3,
  RENDER_ORDER: 1001,
  /** Label world height is a fraction of the camera's vertical FOV at the label's
   *  distance: h = distance * 2·tan(fov/2) * VIEWPORT_HEIGHT_RATIO. This keeps the
   *  label at the same proportion of the viewport height on any screen / window
   *  size / DPI (rem-like consistent sizing), instead of a fixed pixel count that
   *  shrinks or grows with the canvas. */
  VIEWPORT_HEIGHT_RATIO: 0.013,
  /** Default multiplicative clamp applied to a label's VIEWPORT_HEIGHT_RATIO when
   *  the caller has no object-specific clamp ratio. This is the Resonance bounding-box
   *  face-label / dimension-readout scale — 2.5 (250% of the base ratio) so they
   *  match (and stay readable against) the sound-sphere / receiver labels, which
   *  derive their own clamp ratio from their mesh scale clamps. */
  DEFAULT_CLAMP_RATIO: 2.5,
  /** Min/max bounds on a label's effective viewport-height fraction
   *  (i.e. VIEWPORT_HEIGHT_RATIO * clampRatio is clamped into this range), so
   *  labels never shrink to an unreadable sliver when zoomed out nor grow to
   *  screen-filling size when zoomed in. */
  MIN_HEIGHT_RATIO: 0.006,
  MAX_HEIGHT_RATIO: 0.05,
  /** Extra canvas render-resolution multiplier (on top of devicePixelRatio) so
   *  labels stay crisp when zoomed in close instead of looking pixelated. */
  RENDER_SCALE: 6,
  /** Label Z offset above object = distance * SCREEN_SPACE_SIZE * Z_OFFSET_FACTOR */
  Z_OFFSET_FACTOR: 1,
  /** Debounce (ms) before a label sprite is updated after its text changes, so
   *  rapid typing in a sound prompt doesn't re-render label canvases per keystroke. */
  LABEL_UPDATE_DEBOUNCE_MS: 500,
} as const;

/** Mini toolbar over the selected sound in the 3D view (Link to object / Unlink). */
export const SOUND_TOOLBAR = {
  /** Gap (px) between the toolbar and the sound's label chip (beside it, or under it when there is no room). */
  CHIP_GAP_PX: 6,
  /** Offset (px) from the sound's screen point to the toolbar's bottom-left when the sound has no visible label chip. */
  OFFSET_X_PX: 18,
  OFFSET_Y_PX: 62,
  /** Above the viewer overlays, below dialogs and body-portaled menus. */
  Z_INDEX: 40,
} as const;

/** Simulation offset of a linked sound: ghost (hollow sphere at the simulated spot + dashed leader from the sound) and the toolbar's length text. */
export const SIMULATION_OFFSET_GHOST = {
  /** Radius (m) of the hollow sphere at the simulated spot. */
  RADIUS_M: 0.08,
  /** Sphere tessellation (width and height segments): coarse is enough for a wireframe marker. */
  SPHERE_SEGMENTS: 12,
  /** Dashes of the leader line. */
  DASH_SIZE_M: 0.03,
  GAP_SIZE_M: 0.02,
  OPACITY: 0.9,
  /** Above the model and the sound markers. */
  RENDER_ORDER: 9860,
  /** CSS custom property of the marker and leader colour. */
  COLOR_VAR: '--color-warning',
  /** The toolbar reads the offset in cm below this length (m), in metres with two decimals from it. */
  CM_LIMIT_M: 1,
  CM_PER_M: 100,
} as const;

/** Sound label chip (spheres and linked sounds): a leader line from the sound up to a
 *  chip with a speaker disc and the name. Logical canvas px; the chip height is
 *  OBJECT_LABEL.FONT_SIZE + 2 · OBJECT_LABEL.PADDING_V. */
export const SOUND_LABEL = {
  /** Vertical rise of the leader from the anchor to the chip's middle (slot 0). */
  LEADER_RISE: 26,
  /** Horizontal run of the leader's diagonal, then of its flat end. */
  LEADER_DIAGONAL_RUN: 14,
  LEADER_FLAT_RUN: 8,
  LEADER_WIDTH: 2,
  CHIP_BORDER_WIDTH: 1.5,
  /** Inset of the speaker disc from the chip's edge, and gap to the text. */
  ICON_INSET: 4,
  ICON_TEXT_GAP: 6,
  /** Extra rise per stacked label sharing one anchor, as a gap between chips. */
  STACK_GAP: 4,
  /** Canvas margin so the chip border is never clipped. */
  MARGIN: 2,
  FONT_WEIGHT: 500,
  /** The chip's height as a fraction of the viewport height: one on-screen size for every label, whatever its distance. */
  HEIGHT_RATIO: 0.02,
  /** Same, for the label of the selected / focused sound. */
  SELECTED_HEIGHT_RATIO: 0.026,
  /** Words kept in a displayed sound name; more are cut and end with one ellipsis. */
  MAX_NAME_WORDS: 3,
  /** Ends a cut name (one character, never three dots). */
  ELLIPSIS: '\u2026',
  /** Interface elements a label must not be drawn under (the viewer canvas lies below all of them): the Simple-mode
   *  bubble columns and their headings. A label whose chip would overlap one of them is hidden. */
  AVOID_UI_SELECTOR: '#simple-soundscapes-column, #simple-listeners-column, #simple-acoustics-column, .bubble-heading',
  /** Id of the viewer's container, whose box the labels are projected into. */
  VIEWER_CONTAINER_ID: 'speckle-scene-container',
  /** How often (ms) the boxes of the avoided interface elements are read again. */
  AVOID_REFRESH_MS: 200,
} as const;

// Receiver positioning (for direct creation like sound spheres)
export const RECEIVER = {
  DEFAULT_POSITION: [0, RECEIVER_CONFIG.DEFAULT_EAR_HEIGHT_METERS, 0] as [number, number, number],
  RENDER_ORDER: 999,
} as const;

// Listener orientation editing (components/layout/sidebar/listeners/ListenerOrientationWidget.tsx)
export const LISTENER_ORIENTATION = {
  /** Debounce (ms) before the live FPS camera orientation is saved to the listener. */
  SAVE_DEBOUNCE_MS: 300,
  STEP_DEG: 1,        // Y/P/R input step (degrees)
  PRECISION: 1,       // Y/P/R display decimals
  /** Radians below which two orientations are considered equal. */
  EPSILON_RAD: 1e-4,
} as const;

// Shift+arrow listener navigation in first-person mode (utils/listenerNavigation.ts)
export const LISTENER_NAVIGATION = {
  /** Half-angle (degrees) of the cone around an arrow's direction a listener must lie in to be reached. */
  CONE_DEG: 60,
  /** Listeners closer than this (m, horizontally) to the current one are not a step: stacked points. */
  MIN_STEP_M: 0.05,
} as const;

// Sound / listener gizmo extras (lib/three/gumball-*.ts): Rhino-style rotation
// arcs and click-to-type numeric entry (also used by the Resonance room gumball).
export const GUMBALL = {
  /** A press released within this time (ms)... */
  CLICK_MAX_MS: 300,
  /** ...and moved less than this (px) is a click → numeric prompt. Longer = hold. */
  CLICK_MAX_MOVE_PX: 4,
  /** Arc radius in TransformControls gizmo units (translate arrow tips sit at 0.6). */
  ROTATION_ARC_RADIUS: 0.42,
  /** Arc span inside its quadrant, clear of the translate arrows' pickers. */
  ROTATION_ARC_START_DEG: 25,
  ROTATION_ARC_END_DEG: 65,
  /** Visible tube thickness / invisible picking-tube thickness (gizmo units). */
  ROTATION_ARC_TUBE: 0.014,
  ROTATION_ARC_PICK_TUBE: 0.05,
  ROTATION_ARC_OPACITY: 0.9,
  /** Hide an arc when its plane is this close to edge-on (|eye · axis|). */
  ROTATION_ARC_EDGE_ON_DOT: 0.12,
  /** Same colors as TransformControls' arrows so arcs match their axis. */
  AXIS_COLORS: { X: 0xff0000, Y: 0x00ff00, Z: 0x0000ff },
  /** TransformControls' hover color. */
  HOVER_COLOR: 0xffff00,
  RENDER_ORDER: 10001,
  /** Numeric prompt placement / formatting. */
  PROMPT_OFFSET_PX: 14,
  PROMPT_INPUT_WIDTH_PX: 72,
  DISTANCE_UNIT: 'm',
  ANGLE_UNIT: '°',
} as const;

export const GRID_LISTENER_CONFIG = {
  DEFAULT_X_SPACING: 2,     // m
  DEFAULT_Y_SPACING: 2,     // m
  DEFAULT_Z_OFFSET: 1.5,    // m above mid-plane
  MIN_SPACING: 0.5,
  MAX_SPACING: 20,
  MIN_Z_OFFSET: 0,
  MAX_Z_OFFSET: 10,
  SPHERE_SIZE_MULTIPLIER: 0.15,
  SCREEN_SPACE_SIZE: 0.02,
  MIN_SCALE: 0.3,
  MAX_SCALE: 8,
  /** Sentinel DrawnArea.cardIndex for grid-listener areas (not an analysis card). */
  AREA_CARD_INDEX: -1,
  /** Id prefix of a grid listener; its points are `${id}-${index}`. */
  ID_PREFIX: 'grid-listener-',
} as const;

/**
 * Colour scales of the heatmaps and field maps (design-system data colours): each scale's stops are CSS token
 * names in globals.css, low to high (read at render time, colormaps.ts). Blue field is the default heatmap scale;
 * the user picks another in the display settings; signed pressure always uses `PRESSURE_COLOR_SCALE`.
 */
export const COLOR_SCALES: Record<ColorScaleId, { label: string; stops: readonly string[] }> = {
  blueField: {
    label: 'Blue field',
    stops: ['--data-seq-0', '--data-seq-1', '--data-seq-2', '--data-seq-3', '--data-seq-4', '--data-seq-5', '--data-seq-6'],
  },
  rainbow: {
    label: 'Rainbow',
    stops: ['--data-rainbow-0', '--data-rainbow-1', '--data-rainbow-2', '--data-rainbow-3', '--data-rainbow-4'],
  },
  diverging: {
    label: 'Diverging',
    stops: ['--data-div-neg', '--data-div-zero', '--data-div-pos'],
  },
};
/** Scales in the order the display setting lists them. */
export const COLOR_SCALE_IDS: readonly ColorScaleId[] = ['blueField', 'rainbow', 'diverging'];
export const DEFAULT_HEATMAP_COLOR_SCALE: ColorScaleId = 'blueField';
/** Signed pressure (the PFFDTD wave animation) is always drawn on the diverging scale, whatever the setting. */
export const PRESSURE_COLOR_SCALE: ColorScaleId = 'diverging';

/**
 * Grid listeners in a compas_acoustics ray-tracing run: the points are mapped (one EnergyMap, the
 * card's heatmap) and each point's IRs render on demand when it is selected or activated
 * (backend services/grid_heatmap_service.py, POST /api/pyroomacoustics/grid-point-ir).
 */
export const GRID_HEATMAP = {
  /** Pair field `receiver_kind` of a grid point's pairs. */
  RECEIVER_KIND: 'grid',
  /** Outputs a grid run renders (ambisonic orders): MONO and FOA. */
  AMBISONIC_ORDERS: [0, 1] as readonly number[],
  /** Why SOA / TOA, the FDN tails and diffraction are off while a grid listener runs. */
  LOCK_REASON: 'Grid listeners render MONO or FOA with the SH-moments tail and no diffraction',
  /**
   * Parameters of the heatmap: the live SPL (dB(A) of the scene's sounds) and STI
   * (lib/acoustics/speech-metrics.ts), then the document's (backend GRID_HEATMAP_PARAMETERS).
   * `digits`: decimals of the colour bar's bounds.
   */
  PARAMETERS: [
    { key: 'spl', label: 'SPL', unit: 'dB(A)', digits: 0 },
    { key: 'sti', label: 'STI', unit: '', digits: 2 },
    { key: 't30', label: 'T30', unit: 's', digits: 2 },
    { key: 'edt', label: 'EDT', unit: 's', digits: 2 },
    { key: 'c50', label: 'C50', unit: 'dB', digits: 1 },
  ] as const,
  DEFAULT_PARAMETER: 'spl',
  /** Band choice value of the single numbers (SPL: every band, A-weighted; STI: always; the rest: mean of 500 Hz and 1 kHz). */
  BROADBAND: 'all',
  /** The single-number option's label: the SPL adds every band; the rest average 500 Hz and 1 kHz. */
  SINGLE_NUMBER_LABELS: { level: 'Broadband', other: '500 Hz – 1 kHz' },
  /** Option value of "every source together" in the source filter. */
  ALL_SOURCES: 'all',
  /** Poll interval of an on-demand IR job (ms): the job takes about a second in a warm process. */
  IR_POLL_MS: 150,
  /** Owner id prefix of a result card's grid heatmap (uiStore.activeGradientMap.ownerId), + the card id. */
  MAP_OWNER_PREFIX: 'grid-run:',
  /** Format of a grid's speech transfer file (backend GRID_SPEECH_FORMAT, lib/acoustics/grid-speech.ts). */
  SPEECH_FORMAT: 'sib-grid-speech-1',
} as const;

/** Anchor of the calibrated level scale (lib/audio/utils/calibrated-level.ts). */
export const SOURCE_LEVEL = {
  /**
   * Anchor of the level scale: a sound at L dB(A) at 1 m plays with gain L − 98 dBFS before the
   * file's calibration base (lib/audio/utils/calibrated-level.ts); a legacy level in dBFS reads
   * as dBFS + 98 dB(A) (the old default -18 dBFS = 80 dB(A)).
   */
  SPL_AT_0_DBFS: 98,
} as const;

// ============================================================================
// SVG Configuration
// ============================================================================

// Standard SVG namespace (used in all SVG elements)
const SVG_XMLNS = "http://www.w3.org/2000/svg";

// Common SVG properties for icons
export const SVG_ICON_PROPS = {
  XMLNS: SVG_XMLNS,
  FILL: "none" as const,
  STROKE: "currentColor" as const,
  STROKE_WIDTH: "2",
  STROKE_LINECAP: "round" as const,
  STROKE_LINEJOIN: "round" as const
} as const;

// ============================================================================
// UI Timing Configuration (Debounce, Delays, Intervals)
// ============================================================================
export const UI_TIMING = {
  UPDATE_DEBOUNCE_MS: 50,
  RECEIVER_UPDATE_DELAY_MS: 200,
  SCENE_UPDATE_DELAY_MS: 100,
  ENTITY_HIGHLIGHT_DELAY_MS: 800
} as const;

/** Debounce (ms) before a per-user Advanced Settings change is pushed to the server. */
export const USER_PREFERENCES_SAVE_DEBOUNCE_MS = 800;

// ============================================================================
// Audio Timeline Configuration
// ============================================================================
export const AUDIO_TIMELINE = {
  // Fallback duration when no sounds are scheduled (ms)
  DEFAULT_DURATION_MS: 120_000,        // 2 minutes
  // Hard cap on timeline display length (ms)
  MAX_DURATION_MS: 180_000,            // 3 minutes
  // Minimum number of iterations to show per sound
  MIN_ITERATIONS_PER_SOUND: 3,
  // Maximum iterations to render per track (performance cap)
  MAX_ITERATIONS_TO_DISPLAY: 50,
  // Sentinel start (seconds) the orchestrate bake writes for unresolved/excluded
  // iterations — far beyond any real timeline, never a real clip position.
  UNRESOLVED_TIMESTAMP_SEC: 999_999,

} as const;

// Importing Home-stage work into a model (utils/home-elements-import.ts)
export const HOME_IMPORT = {
  /** Speech-line TTS events encode `prompt_index = cardIndex * this + lineIndex`. */
  SPEECH_LINE_PROMPT_INDEX_FACTOR: 10_000,
  /** Assumed clip length (s) after each imported timestamp when sizing the timeline. */
  DEFAULT_CLIP_SECONDS: 10,
  /** Tail (s) added after the last imported clip end. */
  TIMELINE_TAIL_SECONDS: 10,
  /** The extended timeline length is rounded up to a multiple of this (s). */
  TIMELINE_STEP_SECONDS: 30,
} as const;

// ============================================================================
// Scenario Sound-Scene Timeline Configuration
// Per-scenario DAW timeline length (seconds) — a scenario card sets its own,
// which bounds that scenario's generated sound scene in the DAW.
// ============================================================================
export const SCENARIO_TIMELINE = {
  MIN_SECONDS: 30,
  MAX_SECONDS: 600,
  STEP_SECONDS: 30,
} as const;

/** Scenario card "People" slider (Detailed mode). The card defaults to Auto (null): the scenarist infers the people. */
export const SCENARIO_PEOPLE = {
  /** Slider value when Auto is turned off and no count was inferred yet. */
  DEFAULT: 5,
  MIN: 0,
  MAX: 20,
} as const;

// ============================================================================
// DAW Dock (bottom-docked mini-DAW) Layout Constants
// ============================================================================
export const DAW = {
  TRACK_HEIGHT: 52,
  MIN_TRACK_HEIGHT: 28,
  MAX_TRACK_HEIGHT: 120,
  /** Below this track height, the track head's sub-label ("Background · 5 clips") is hidden
   *  so the title and fader rows keep the full track height instead of being clipped. */
  TRACK_HEIGHT_SUBLABEL_MIN: 60,
  HEAD_WIDTH: 168,
  RULER_HEIGHT: 26,
  /** Pointer travel (px) on the ruler before a click-to-seek becomes a loop-region drag. */
  RULER_LOOP_DRAG_THRESHOLD_PX: 4,
  /** Loop regions shorter than this (ms) are discarded on release. */
  MIN_LOOP_REGION_MS: 50,
  /** Grab zone (px) centred on each loop-region edge for resizing it. */
  LOOP_HANDLE_HIT_PX: 10,
  /** Visible grip on each loop-region edge (px). */
  LOOP_HANDLE_GRIP_WIDTH_PX: 4,
  LOOP_HANDLE_GRIP_HEIGHT_PX: 14,
  /** Clips may end this far (ms) past the timeline end before the overrun warning shows (float slack). */
  OVERRUN_TOLERANCE_MS: 50,
  TOP_BAR_HEIGHT: 14,
  SNAP_MAGNET_PX: 6,
  EDGE_AUTOSCROLL_PX: 40,
  MIN_DOCK_HEIGHT: 140,
  /** Auto-fit (first expand / track changes) never grows the dock past this share of the window height. */
  AUTO_FIT_MAX_DOCK_RATIO: 1 / 3,
  /** Hard cap — the user can drag the dock up to this share of the window height. */
  MAX_DOCK_RATIO: 2/3,
  MIN_PX_PER_SECOND: 1,
  MAX_PX_PER_SECOND: 200,
  /** Zoom factor of one wheel notch (Ctrl+wheel = track height, Alt+wheel = px/sec). */
  WHEEL_ZOOM_IN: 1.1,
  WHEEL_ZOOM_OUT: 0.9,
  /** Auto-fit track height = default track height lowered by this many wheel-out notches. */
  FIT_TRACK_HEIGHT_NOTCHES: 2,
  /** Right-edge slack (px) so the auto-fitted timeline never triggers a horizontal scrollbar. */
  FIT_SCROLLBAR_ALLOWANCE: 12,
  /** px/sec used until the viewport width is known. */
  FALLBACK_PX_PER_SECOND: 10,
  /** Sound-group header row: one line (chevron, name in the group colour, count, then M / S / level offset). */
  GROUP_HEADER_HEIGHT: 22,
  /** Tallest clip bar (px) a collapsed group draws in its header lane (one band per hidden track). */
  GROUP_SUMMARY_CLIP_HEIGHT: 3,
  /** Share (%) of a sound group's colour washed over its timeline header, track heads and lanes, and its scene-panel rows. */
  GROUP_TINT_PERCENT: 8,
  /** Share (%) of the category colour in a clip's fill: resting, overlapping another clip, hovered, selected. */
  CLIP_FILL_PERCENT: { REST: 30, OVERLAP: 20, HOVER: 42, SELECTED: 50 },
  /** Share (%) of the category colour in a clip's outline and in its waveform (the rest is the text colour). */
  CLIP_BORDER_PERCENT: 65,
  CLIP_WAVEFORM_PERCENT: 60,
  /** Clearance (px) a trigger connection line keeps from the clip it arrives at before turning into it. */
  TRIGGER_LINE_GAP_PX: 8,
  /** The ruler's "remove loop" button (px), at the end of the loop region. */
  LOOP_REMOVE_BUTTON_SIZE: 12,
  /** Pointer travel (px) before a press on a track head becomes a drag onto a group header. */
  GROUP_DRAG_THRESHOLD_PX: 4,
} as const;

/** Per-clip trim: edge-drag handles on each DAW clip. */
export const DAW_CLIP_TRIM = {
  /** Width of the grab zone on each clip edge (px). */
  HANDLE_WIDTH_PX: 6,
  /** Width of the visible edge bar shown on hover/selection (px). */
  HANDLE_BAR_PX: 2,
  /** Shortest a clip may be trimmed to (ms). */
  MIN_DURATION_MS: 100,
} as const;

// ============================================================================
// Audio Mode Configuration & UI
// ============================================================================

/** Distance threshold (meters) above which a source/receiver is flagged as not at its simulation position */
export const SIMULATION_POSITION_THRESHOLD = 0.2;

/** One distance (meters) with two roles. Grouping: source positions are quantised to a cell of this size
 *  (`computePositionKey`), so sounds in one cell are simulated once, as one source. Matching: a sound plays the
 *  impulse response of a simulated source up to this far away (`resolveSimSourceKey`, grid heatmap, IR labels,
 *  mismatch colouring). */
export const SIMULATION_POSITION_MATCH_THRESHOLD = 1.0;

// ============================================================================
// Pyroomacoustics Acoustic Simulation Configuration
// ============================================================================

// Simulation Modes
export const PYROOMACOUSTICS_SIMULATION_MODE_MONO = "mono"; // Single microphone (1 channel)
export const PYROOMACOUSTICS_SIMULATION_MODE_FOA = "foa"; // First-Order Ambisonics (4 channels: W, Y, Z, X - ACN/N3D)

// Card output choices of the geometric card. SOA / TOA both run simulation_mode "hoa" with
// ambisonic_order 2 / 3 (lib/acoustics/geometric-engine.ts outputChoice / settingsForOutputChoice).
export const SIMULATION_OUTPUT_SOA = "soa";
export const SIMULATION_OUTPUT_TOA = "toa";

// Simulation Mode Display Names (keyed by simulation mode or output choice)
export const PYROOMACOUSTICS_SIMULATION_MODE_NAMES = {
  [PYROOMACOUSTICS_SIMULATION_MODE_MONO]: "Mono (1-ch)",
  [PYROOMACOUSTICS_SIMULATION_MODE_FOA]: "FOA (4-ch)",
  [SIMULATION_OUTPUT_SOA]: "SOA (9-ch)",
  [SIMULATION_OUTPUT_TOA]: "TOA (16-ch)",
} as const;

// Default Simulation Settings
export const PYROOMACOUSTICS_DEFAULT_MAX_ORDER = 2; // Default image-source (ISM) reflection order
export const PYROOMACOUSTICS_DEFAULT_RAY_TRACING = true; // Default ray tracing state
export const PYROOMACOUSTICS_DEFAULT_AIR_ABSORPTION = true; // Default air absorption state
export const PYROOMACOUSTICS_DEFAULT_SIMULATION_MODE = PYROOMACOUSTICS_SIMULATION_MODE_MONO; // Default simulation mode

// Parameter Ranges
export const PYROOMACOUSTICS_MAX_ORDER_MIN = 0; // Direct path only
export const PYROOMACOUSTICS_MAX_ORDER_MAX = 20; // Maximum reflection order

export const PYROOMACOUSTICS_RAY_TRACING_N_RAYS = 10000; // Default number of rays
export const PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MIN = 1000; // Minimum number of rays
export const PYROOMACOUSTICS_RAY_TRACING_N_RAYS_MAX = 50000; // Maximum number of rays
// Ray-count estimate (late-tail receiver-hit density). Receiver radius / bin size mirror
// backend/config/constants.py (PYROOMACOUSTICS_RAY_TRACING_RECEIVER_RADIUS / _HIST_BIN_SIZE).
export const PYROOMACOUSTICS_RAY_TRACING_RECEIVER_RADIUS = 0.5; // Receiver sphere radius (m)
export const PYROOMACOUSTICS_RAY_TRACING_HIST_BIN_SIZE = 0.004; // Energy histogram bin (s)
// Target per-histogram-bin level error ΔL for the recommended ray count (Vorländer,
// Auralization 2008; COMSOL "Chamber Music Hall" uses 1 dB). See lib/acoustics/ray-count-estimate.ts.
export const PYROOMACOUSTICS_RAY_TRACING_MAX_ERROR_DB = 1;
export const PYROOMACOUSTICS_DEFAULT_SCATTERING = 0.05; // Default scattering coefficient (0-1)
export const PYROOMACOUSTICS_SCATTERING_MIN = 0.0; // Minimum scattering (specular reflection)
export const PYROOMACOUSTICS_SCATTERING_MAX = 1.0; // Maximum scattering (diffuse reflection)

// Grid Receiver Simulation
export const PYROOMACOUSTICS_DEFAULT_ENABLE_GRID = false; // Grid simulation disabled by default

// One process per emitter room (up to the backend's PYROOMACOUSTICS_MAX_PROCESSES)
export const PYROOMACOUSTICS_DEFAULT_PARALLEL = true;

// ----------------------------------------------------------------------------
// compas_acoustics engine (mirrors backend/config/constants.py ACOUSTICS_* / CA_*)
// ----------------------------------------------------------------------------
export const PYROOMACOUSTICS_SIMULATION_MODE_HOA = "hoa"; // Higher-order ambisonics, (order+1)^2 channels

/** Settings of the geometric (ray-tracing) card that only the compas_acoustics engine runs. */
export const GA_ENGINE = {
  AUTO: 'auto',
  COMPAS_ACOUSTICS: 'compas_acoustics',
  PYROOMACOUSTICS: 'pyroomacoustics',
  NAMES: {
    auto: 'Automatic',
    compas_acoustics: 'compas_acoustics',
    pyroomacoustics: 'pyroomacoustics (legacy)',
  } as Record<string, string>,
  DIFFRACTION_OFF: 'off',
  DIFFRACTION_NAMES: {
    off: 'Off',
    udfa: 'UDFA (fast)',
    btms: 'BTMS (reference)',
  } as Record<string, string>,
  DIFFRACTION_HINTS: {
    off: 'No sound bends around edges.',
    udfa: 'First-order universal diffraction filter: sound reaches behind obstacles and around corners.',
    btms: 'Biot-Tolstoy-Medwin-Svensson line integrals, first and second order. Slower; ambisonic output only.',
  } as Record<string, string>,
  TAIL_DEFAULT: 'auto',
  TAIL_NAMES: {
    auto: 'Automatic (FDN)',
    reference: 'Ray-traced as reference (FDN)',
    eyring: 'Statistical, Eyring (FDN)',
    sabine: 'Statistical, Sabine (FDN)',
    moments: 'Ray-traced SH moments',
  } as Record<string, string>,
  TAIL_HINTS: {
    auto: 'Ray-traced when ray tracing is on, Eyring otherwise (feedback-delay network).',
    reference: 'The late reverberation follows the energy decay of a ray-traced run with this card\'s rays (feedback-delay network).',
    eyring: 'Diffuse-field decay from the room volume and absorption (feedback-delay network). No rays; best for evenly absorbing rooms.',
    sabine: 'Sabine decay (feedback-delay network). No rays; only for lightly absorbing rooms.',
    moments: 'Noise shaped by the spherical-harmonic energy moments of this card\'s rays: the late energy, its decay and the direction it arrives from are the rays\' own. FOA only.',
  } as Record<string, string>,
  /** Late field from the rays' SH energy moments (compas_acoustics late_field="moments"); FOA only. */
  TAIL_MOMENTS: 'moments',
  /** What an SOA / TOA card with the moments tail runs instead. */
  TAIL_MOMENTS_FALLBACK: 'reference',
  /** Cards saved with removed tail values still load as Automatic. */
  TAIL_ALIASES: { ray_tracing: 'auto', legacy: 'auto' } as Record<string, string>,
  AMBISONIC_ORDER_DEFAULT: 2,
  AMBISONIC_ORDER_MAX: 3,
  N_SLOPES_MAX: 3,
  SEED_DEFAULT: 42,
  /** Last reflection order of the sound paths a run stores (backend ACOUSTIC_PATHS_MAX_ORDER; capped at the run's order). */
  PATHS_MAX_ORDER_DEFAULT: 1,
  PATHS_MAX_ORDER_MAX: 6,
  SEED_MAX: 9999,
  /** A ray ends this many dB below its start energy (backend CA_RAY_ENERGY_THRESHOLD_DB_*; pyroomacoustics' own is 70). */
  RAY_ENERGY_THRESHOLD_DB_DEFAULT: 120,
  RAY_ENERGY_THRESHOLD_DB_MIN: 60,
  RAY_ENERGY_THRESHOLD_DB_MAX: 160,
  AIR_TEMPERATURE_MIN_C: 0,
  AIR_TEMPERATURE_MAX_C: 30,
  AIR_TEMPERATURE_DEFAULT_C: 20,
  AIR_HUMIDITY_DEFAULT: 50,
} as const;

/** Hybrid wave + geometric card (mirrors HYBRID_* in backend/config/constants.py). */
export const HYBRID = {
  CROSSOVER_MODE_DEFAULT: 'schroeder' as 'schroeder' | 'manual',
  CROSSOVER_HZ_DEFAULT: 200,
  CROSSOVER_HZ_MIN: 40,
  CROSSOVER_HZ_MAX: 2000,
  CROSSOVER_HZ_STEP: 5,
  CROSSOVER_FACTOR_DEFAULT: 1,
  CROSSOVER_FACTOR_MIN: 0.5,
  CROSSOVER_FACTOR_MAX: 4,
  CROSSOVER_FACTOR_STEP: 0.25,
  /** The wave solver runs to this x the crossover (headroom: its response is low-passed at its fmax). */
  WAVE_FMAX_MARGIN: 1.5,
  /** Key of the job's progress `partial` and of the results' hybrid header carrying the fitted wave parameters. */
  WAVE_ADJUSTMENT_KEY: 'wave_adjustment',
  LEVEL_MATCH_DEFAULT: false,
  DEFAULT_PPW: 12,
  /** |wave - rays| level in the crossover octave above which the join is flagged (dB). */
  MISMATCH_WARNING_DB: 4,
  /** Eyring estimate inputs when no run exists yet: mean absorption assumed when nothing is assigned. */
  ESTIMATE_MEAN_ABSORPTION: 0.2,
  /** Octave bands up to this (Hz) give the low-frequency absorption of a material for the estimate. */
  ESTIMATE_MAX_BAND_HZ: 500,
  ESTIMATE_ABSORPTION_MIN: 0.01,
  ESTIMATE_ABSORPTION_MAX: 0.95,
  /** 24·ln(10) / c at 343 m/s (s/m), the Sabine / Eyring constant. */
  SABINE_CONSTANT: 0.161,
  PARTS_DEFAULT: 'both' as 'both' | 'wave' | 'rays',
} as const;

/** Crossover band of the hybrid card (CrossoverBand.tsx): a log frequency axis. */
export const HYBRID_BAND = {
  AXIS_MIN_HZ: 20,
  AXIS_MAX_HZ: 20000,
  AXIS_TICKS_HZ: [20, 100, 1000, 10000, 20000],
  HEIGHT_PX: 42,
  /** Dragging within this ratio of the recommended frequency snaps back to it (Schroeder × 1). */
  SNAP_RATIO: 0.04,
  /** Arrow keys move the handle by this ratio (Shift: the large one). */
  KEY_STEP_RATIO: 1.02,
  KEY_STEP_RATIO_LARGE: 1.15,
  /** Decorative curves: wave cycles across the wave part, ray zig-zags in the ray part. */
  WAVE_CYCLES: 7,
  RAY_LINES: 3,
  RAY_BOUNCES: 6,
} as const;

/** Reverberation-time estimate meter of the scene bottom bar (components/scene/RtMeterButton.tsx), Acoustics view mode only. */
export const RT_METER = {
  /** Octave bands the estimate covers (the bands of the material coefficients). */
  BANDS_HZ: CUSTOM_MATERIAL.CENTER_FREQS as readonly number[],
  /** The bands whose mean is the one number of the button. */
  HEADLINE_BANDS_HZ: [500, 1000] as readonly number[],
  /** Target range of the headline until the user sets one (s). */
  DEFAULT_TARGET_S: { min: 0.4, max: 1.0 },
  TARGET_STEP_S: 0.1,
  /** Lowest and highest value either end of the target may take (s). */
  TARGET_RANGE_S: { min: 0.1, max: 10 },
  /** The plot's time axis ends at a multiple of this (s). */
  AXIS_STEP_S: 0.5,
  DECIMALS: 2,
  PANEL_WIDTH: 260,
  LABEL: 'RT',
  /** Button hover text: the title, then where the number comes from. */
  TIP_TITLE: 'Reverberation time',
  TIP: 'Estimated with the Eyring formula from the region box and assigned materials.',
  /** Source line while an activated card's simulated T30 is shown (the card name follows). */
  TIP_SIMULATED: 'Simulated T30',
  /** Added to the hover text when the headline is outside the target range (the range follows). */
  OUTSIDE_NOTE: 'Outside the target range',
  PANEL_TITLE: 'Reverberation time',
  /** Source line of the panel: the estimate, or the simulated card (`SOURCE_SIMULATED · <card name>`). */
  SOURCE_ESTIMATE: 'Estimate from materials',
  SOURCE_SIMULATED: 'Simulated',
  NOTE: 'Estimate before simulation. Run a simulation for measured values.',
  NOTE_SIMULATED: 'T30 per octave band, averaged over the listeners of the card.',
  OUTSIDE_WORD: 'outside the target',
  TARGET_LABEL: 'Target',
  TARGET_MIN_LABEL: 'Target minimum (s)',
  TARGET_MAX_LABEL: 'Target maximum (s)',
} as const;

/** Sound paths a run stores, drawn in the 3D view for the hovered / selected IR (acousticPathsStore). */
export const ACOUSTIC_PATHS = {
  RENDER_ORDER: 9850,
  /** Reflection lines fade with order: opacity = BASE * FALLOFF^order. */
  PATH_OPACITY: 0.95,
  PATH_OPACITY_FALLOFF: 0.72,
  /** Dashes of the diffracted paths. */
  DASH_SIZE_M: 0.12,
  GAP_SIZE_M: 0.08,
  COLOR_VARS: {
    DIRECT: '--color-foreground',
    /** Reflection order 1..n cycles through these. */
    ORDERS: ['--color-primary', '--color-material-start', '--color-material-mid', '--color-material-end', '--color-success'],
    DIFFRACTED: '--color-warning',
  },
} as const;

// ============================================================================
// Simulation mesh preparation + geometry preflight
// (mirrors backend/config/constants.py SIM_MESH_* / MeshPrepSettings)
// ============================================================================

/** Defaults of Advanced settings > Acoustics > Simulation geometry. */
export const SIMULATION_MESH_SETTINGS_DEFAULTS = {
  weld_tolerance_mm: 0.1,
  merge_coplanar: true,
  coplanar_angle_deg: 1.0,
  coplanar_distance_mm: 1.0,
  detect_two_sided: true,
  visibility_quality: 'standard',
} as const;

/** Slider ranges of the simulation geometry settings (backend clamps to the same). */
export const SIMULATION_MESH_SETTINGS_RANGES = {
  WELD_TOLERANCE_MM: { MIN: 0, MAX: 50, STEP: 0.1 },
  COPLANAR_ANGLE_DEG: { MIN: 0.1, MAX: 10, STEP: 0.1 },
  COPLANAR_DISTANCE_MM: { MIN: 0.1, MAX: 20, STEP: 0.1 },
} as const;

export const SIMULATION_PREFLIGHT = {
  POLL_INTERVAL_MS: 800,
  /** Progress partial "stage" of a wave check once its mesh issues are written (backend WAVE_CHECK_STAGE_MESH_CHECKED). */
  MESH_CHECKED_STAGE: 'mesh_checked',
  /** Render order above the Speckle model, below sound spheres' labels. */
  RENDER_ORDER: 9800,
  FACE_OPACITY: 0.92,
  GHOST_FACE_OPACITY: 0.35,
  EDGE_OPACITY: 0.35,
  /** Pull the preview in front of the coincident Speckle surfaces. */
  POLYGON_OFFSET_FACTOR: -1,
  POLYGON_OFFSET_UNITS: -4,
  LEAK_DASH_SIZE_M: 0.15,
  LEAK_GAP_SIZE_M: 0.1,
  /** Padding (m) around an issue when the camera frames it. */
  FOCUS_PADDING_M: 1.5,
  /** Fit factor passed to CameraController.setCameraView. */
  FOCUS_FIT: 1.2,
  /** Max objects listed under an issue in the panel. */
  MAX_LISTED_OBJECTS: 6,
  /** Preview of a seed fix in 3D: a ghost sphere at the target and an arrow from the current spot. */
  FIX_PREVIEW: {
    /** Above the preview mesh, below the sound spheres' labels. */
    RENDER_ORDER: 9805,
    /** Radius (m) of the ghost at the target. */
    GHOST_RADIUS_M: 0.1,
    GHOST_OPACITY: 0.55,
    /** Sphere tessellation (width and height segments). */
    SPHERE_SEGMENTS: 16,
    ARROW_HEAD_LENGTH_M: 0.12,
    ARROW_HEAD_WIDTH_M: 0.07,
    /** CSS custom properties of the target ghost and of the arrow. */
    TARGET_COLOR_VAR: '--color-success',
    ARROW_COLOR_VAR: '--color-warning',
    /** Padding (m) around the from / to points when the camera frames the fix. */
    FRAME_PADDING_M: 1.5,
  },
} as const;

// ============================================================================
// PFFDTD (Wave-based GPU FDTD simulation)
// (mirrors backend/config/constants.py PFFDTD_*)
// ============================================================================

export const PFFDTD = {
  DEFAULT_FMAX: 500, // Hz — the IR is band-limited to this
  FMAX_MIN: 100,
  FMAX_MAX: 4000,
  FMAX_STEP: 50,
  /**
   * Points per wavelength at fmax of a new card = RECOMMENDED_PPW (mirrors PFFDTD_DEFAULT_PPW). The
   * cards show it as a grid spacing: h = c / (fmax · PPW).
   */
  DEFAULT_PPW: 12,
  /**
   * Recommended grid: RECOMMENDED_PPW keeps the grid's sound-speed error at fmax under 1 % (decay,
   * clarity, band levels and auralisation do not need more). In single precision it is lowered,
   * down to RECOMMENDED_PPW_MIN, to keep the spacing at SINGLE_MIN_SPACING_M or coarser.
   */
  RECOMMENDED_PPW: 12,
  RECOMMENDED_PPW_MIN: 10,
  /** Grid spacing slider step (mm). */
  SPACING_STEP_MM: 0.1,
  /** Solver precision of a new card (mirrors PFFDTD_PRECISION_DEFAULT); single = half the GPU memory, ~1.5x faster. */
  DEFAULT_PRECISION: 'double' as const,
  /**
   * Single precision matches double at any reverberation time down to this grid spacing (m);
   * finer grids drift in the low bands (mirrors PFFDTD_SINGLE_MIN_SPACING_M; benchmark
   * backend/tests/benchmarks/precision_rt).
   */
  SINGLE_MIN_SPACING_M: 0.02,
  /** Grid estimate (mirrors backend utils/pffdtd_grid.py): halo cells per axis. */
  GRID_PADDING_CELLS: 8,
  /** GPU bytes per grid point: two pressure fields (float32 / float64). */
  BYTES_PER_NODE: { single: 8, double: 16 } as const,
  /** Refresh of the available GPU memory while a wave card is open. */
  GPU_MEMORY_POLL_MS: 15000,
  /** Label of the slider tick past which the grid no longer fits the available GPU memory. */
  GPU_MAX_MARKER_LABEL: 'GPU max',
  PPW_MIN: 6,
  PPW_MAX: 80,
  /** Above this PPW the grid dispersion error is negligible ("phase accurate"). */
  PHASE_ACCURATE_PPW: 28,
  DEFAULT_DURATION: 1.0, // s, IR length
  DURATION_MIN: 0.05,
  DURATION_MAX: 5.0,
  DURATION_STEP: 0.05,
  DEFAULT_AIR_ABSORPTION: true,
  DEFAULT_ANIMATION_MS: 50,
  ANIMATION_MS_MIN: 10,
  ANIMATION_MS_MAX: 300,
  ANIMATION_MS_STEP: 5,
  ANIM_FRAMES: 120,
  /** PFFDTD c(20 °C). */
  SPEED_OF_SOUND: 343.2,
  STATUS_POLL_INTERVAL_MS: 1500,
  PREVIEW_POLL_INTERVAL_MS: 800,
  /** Material index of rigid (unassigned) boundary nodes in the preview points file. */
  RIGID_MATERIAL_INDEX: 255,
  /** Frontend id prefix of the (shared pyroomacoustics) material database; the backend legend omits it. */
  MATERIAL_ID_PREFIX: 'pyroom_',
  /** Free positioning (mirrors PFFDTD_FREE_* in backend/config/constants.py). */
  DEFAULT_FREE_MODE: 'off',
  FREE_GRID_SPACING_DEFAULT: 0.5, // m
  FREE_GRID_SPACING_MIN: 0.1,
  FREE_GRID_SPACING_MAX: 2.0,
  FREE_GRID_SPACING_STEP: 0.05,
  /** A moved object snaps to the nearest grid point within this (m); farther needs a re-run. */
  FREE_SNAP_RADIUS_M: 0.5,
  /** Directional sources: reciprocal runs = listeners × (4 for FOA); mirrors PFFDTD_DIRECTIONAL_MAX_RUNS. */
  DIRECTIONAL_MAX_RUNS: 64,
  /** Wait this long after the last move before asking for the new IR. */
  FREE_DEBOUNCE_MS: 500,
  /** A free object counts as moved once it is this far (m) from the position its IR was made for. */
  FREE_MOVE_EPSILON_M: 0.001,
  /** Static URL prefix of the run's IR WAVs (backend PFFDTD_RIR_URL_PREFIX). */
  RIR_URL_PREFIX: '/static/pffdtd_rir',
} as const;

/** Viewer overlays of the wave-based card (voxel preview, SPL map, wave animation). */
export const PFFDTD_VISUALS = {
  /** Plane sits this far off the field height / slice position along its normal (same offset as the gradient map). */
  PLANE_Z_OFFSET_M: 0.03,
  /** Strength-G volume slice position slider step (m); positions between lattice layers interpolate. */
  SLICE_STEP_M: 0.01,
  PLANE_OPACITY: 0.85,
  RENDER_ORDER: 100,
  VOXEL_RENDER_ORDER: 9790,
  VOXEL_OPACITY: 0.9,
  /** Problem marker sphere radius in grid cells (clearance / clash). */
  MARKER_RADIUS_CELLS: 3,
  MARKER_SPHERE_SEGMENTS: 12,
  LEAK_POINT_SIZE_CELLS: 2,
  /** Animation playback rates (frames per second). */
  FPS_OPTIONS: [10, 15, 24, 30] as const,
  DEFAULT_FPS: 15,
  /** Padding (m) around problem markers when the camera frames them. */
  FOCUS_PADDING_M: 1.0,
  FOCUS_FIT: 1.2,
  /** Colour LUT size (the SPL map and the wave animation). */
  LUT_SIZE: 256,
  /** CSS tokens resolved at render time. */
  COLOR_VARS: {
    RIGID: '--color-secondary-hover',
    WALL: '--color-foreground',
    ERROR: '--color-error',
    WARNING: '--color-warning',
    INFO: '--color-primary',
    FREE_GRID: '--color-primary',
  },
  /** Free-positioning candidate grid points (size in m, world units). */
  FREE_GRID_POINT_SIZE_M: 0.06,
  FREE_GRID_OPACITY: 0.55,
  FREE_GRID_RENDER_ORDER: 9780,
} as const;

// Generic speed of sound — shared by all simulation engines
export const DEFAULT_SPEED_OF_SOUND = 343; // m/s
export const SPEED_OF_SOUND_MIN = 300;
export const SPEED_OF_SOUND_MAX = 400;

// ============================================================================
// Area Drawing Constants (polygon drawing on 3D surfaces)
// ============================================================================
export const AREA_DRAWING = {
  SNAP_DISTANCE_PX: 10,
  FILL_OPACITY_DEFAULT: 0.4,
  FILL_OPACITY_GENERATED: 0.5,
  POINT_PREVIEW_SIZE: 0.15,
  HEARING_HEIGHT: 1.5,
  EXTRUDE_DISTANCE: 5.0,
  MIN_VERTICES: 3,
  RENDER_ORDER: 90,
  LABEL_FONT_SIZE: 14,
  /** Sentinel DrawnArea.cardIndex (key in the area store) of the area drawn in the scene composer, before the scene card exists. */
  COMPOSER_DRAFT_INDEX: -2,
  /** Label of that area in the 3D view. */
  COMPOSER_DRAFT_LABEL: 'Scene area',
  /** Sentinel area index of the zone outline shown while a zone group header is hovered (never in the area store). */
  ZONE_HOVER_INDEX: -3,
  /**
   * Sentinel area index of the first zone proposed on the zones step (the next ones count down from it); every index
   * at or below it is a proposal outline, never in the area store.
   */
  ZONE_PROPOSAL_INDEX_BASE: -100,
} as const;

// ============================================================================
// Sound Categories (foley analysis)
// ============================================================================

/**
 * Canonical sound-category labels, hues and hover text: the one source of the category colour.
 *
 * "The same colour" means the same hue family per category on each surface: `color` on a normal surface
 * (paper cards, the DAW dock) and `onBlueColor` on a blue generated card, where the primary blue would
 * vanish, so background takes a light tint of it. Every surface draws the hue as a dot (the sound card's
 * category Badge `dotColor`, the DAW track head dot) through `soundCategoryColor`, so two categories never
 * collapse into one colour (the old on-blue Badge variants turned both background and speech yellow).
 */
export const SOUND_CATEGORIES = {
  background: {
    label: 'Background', color: 'var(--color-primary)',
    onBlueColor: 'color-mix(in srgb, var(--color-primary) 45%, var(--color-on-blue))',
    description: 'Continuous ambience that plays for the whole scene',
  },
  sound_event: {
    label: 'Sound Event', color: 'var(--color-success)', onBlueColor: 'var(--color-success)',
    description: 'Discrete sound placed at points in time',
  },
  speech: {
    label: 'Speech', color: 'var(--color-warning)', onBlueColor: 'var(--color-warning)',
    description: 'Spoken dialogue lines',
  },
} as const;

/** Hue of a sound category (grey when uncategorized) on a normal surface or on a blue card. */
export function soundCategoryColor(key: SoundCategoryKey | undefined, onBlue = false): string {
  if (!key) return onBlue ? 'var(--color-on-blue-muted)' : 'var(--color-secondary-hover)';
  return onBlue ? SOUND_CATEGORIES[key].onBlueColor : SOUND_CATEGORIES[key].color;
}

/** Hover text for a sound-category badge / DAW track dot. */
export function soundCategoryTooltip(key: SoundCategoryKey | undefined): string {
  if (!key) return 'Uncategorized sound';
  return `${SOUND_CATEGORIES[key].label} — ${SOUND_CATEGORIES[key].description}`;
}

export type SoundCategoryKey = keyof typeof SOUND_CATEGORIES;

/**
 * Normalize a raw category string to a canonical `SOUND_CATEGORIES` key.
 * Handles variations like "background_sound", "sound event", "Sound Event".
 * Returns undefined for unknown categories.
 */
export function normalizeSoundCategory(category?: string | null): SoundCategoryKey | undefined {
  if (!category) return undefined;
  const cat = category.toLowerCase().replace(/[\s-]+/g, '_');
  if (cat === 'background' || cat === 'background_sound') return 'background';
  if (cat === 'sound_event' || cat === 'sound event') return 'sound_event';
  if (cat === 'speech') return 'speech';
  return undefined;
}

// ============================================================================
// Simple (bubble) UI mode
// ============================================================================
// Floating-circle presentation that replaces the sidebars (see
// components/simple/**, store/sceneWorkflowStore.ts). Sizes are `physical`
// (constant CSS px); panel heights are clamped-fluid via dvh.
/** Save / clear an Object Explorer hide-isolate view on a scene or simulation card (both modes). */
export const SAVED_OBJECT_VISIBILITY = {
  SAVE_LABEL: 'Save object visibility',
  RESAVE_LABEL: 'Update saved object visibility',
  CLEAR_LABEL: 'Clear saved visibility',
  TOAST_ALL_VISIBLE: 'Saved object visibility: all visible',
  CLEARED_TOAST: 'Saved object visibility cleared',
} as const;

/** "Copy materials to …" rows of the simulation card menus (both modes). */
export const COPY_MATERIALS = {
  /** Expert card parent row (targets as sub-items) / Simple bubble row prefix. */
  LABEL: 'Copy materials to',
  /** Simulation types whose cards hold Speckle material assignments. */
  TYPES: ['pyroomacoustics', 'pffdtd', 'hybrid', 'import-irs'] as const,
} as const;

export const SIMPLE_MODE = {
  /** Default UI mode for a browser with no persisted choice. */
  DEFAULT_UI_MODE: 'simple' as const,
  /** DOM ids of the bubble columns (SectionHighlight targets from SimulationSummaryBar). */
  SOUNDSCAPES_COLUMN_ID: 'simple-soundscapes-column',
  LISTENERS_COLUMN_ID: 'simple-listeners-column',
  ACOUSTICS_COLUMN_ID: 'simple-acoustics-column',
  BUBBLE_SIZE: 36,             // px — scene / simulation bubble diameter
  EXIT_BUTTON_SIZE: 26,         // px — "Leave FPS view" button beside the active listener
  FLYOUT_POWER_SIZE: 26,        // px — power button inside a bubble's hover flyout
  POWER_ICON_SIZE: 13,          // px — power glyph in the flyout / panel header
  DELETE_CONFIRM_WIDTH: 168,    // px — remove confirmation popover above a card's trash button
  DELETE_CONFIRM_GAP: 6,        // px — between the trash button and its confirmation
  DELETE_CONFIRM_MARGIN: 8,     // px — minimum distance from the viewport edges
  DELETE_CONFIRM_Z_INDEX: 220,  // above floating cards / panels (incl. PANEL_RAISED_Z_INDEX), below modals
  BUBBLE_GAP: 10,               // px — vertical gap between bubbles
  RING_STROKE: 2,               // px — progress ring stroke width
  EDGE_MARGIN: 16,              // px — column distance from the screen edge
  TOP_OFFSET: 16,               // px — left column label top
  RIGHT_TOP_OFFSET: 16,         // px — right column label top
  LISTENERS_BOTTOM_GAP: 12,     // px — gap between the bottom bar (or docked DAW) and the listener stack
  PANEL_GAP: 12,                // px — gap between a bubble column and its panel
  HEADING_HEIGHT: 24,           // px — column heading row above / below a bubble column
  SCROLL_BUTTON_HEIGHT: 18,     // px — "more above / below" arrow pill of an overflowing column
  SCROLL_WHEEL_STEP_PX: 60,     // px of wheel delta per one-bubble scroll step
  SCROLL_DRAG_THRESHOLD_PX: 6,  // px — pointer travel before a press becomes a column / reorder drag
  REORDER_SHIFT_MS: 150,        // ms — neighbour slide while a bubble is dragged to a new position
  RIGHT_COLUMNS_GAP: 16,        // px — minimum space kept between the Acoustics and Listeners columns
  PANEL_WIDTH: 'var(--sidebar-default-width)',
  PANEL_MAX_HEIGHT: 'min(720px, calc(var(--ui-dvh) - var(--scene-bottom-bar-height) - 80px))',
  COMPOSER_WIDTH: 360,          // px — prompt composer panel width
  COMPOSER_MAX_PROMPT: 600,     // chars
  Z_INDEX: 25,                  // above scene overlays, below modals/toasts
  PANEL_RAISED_Z_INDEX: 205,    // scene panel brought in front of the docked DAW (200), below the bottom bar (210)
  /** Relative weight of each pipeline step in the global progress ring. */
  STEP_WEIGHTS: { analyze: 0.2, scenario: 0.2, foley: 0.2, generate: 0.4 },
  STEP_LABELS: {
    analyze: 'Read the model',
    scenario: 'Write the scenario',
    foley: 'Choose sounds and voices',
    generate: 'Generate sounds',
  },
  /** Label of the generate step while the orchestrate agent schedules the timeline. */
  ORCHESTRATE_LABEL: 'Arrange on the timeline',
  THINKING_BOX_HEIGHT: 120,     // px — fixed height of the expanded AI-thinking box
  /** Diffusion steps applied to the scene's own sound cards (always the full count). */
  DIFFUSION_STEPS: DEFAULT_DIFFUSION_STEPS,
  DURATION_OPTIONS_MS: [30_000, 60_000, 120_000],
  DEFAULT_DURATION_MS: 30_000,
  /** Delay before a chip single click commits, so a double click doesn't also cycle (ms). */
  CHIP_DOUBLE_CLICK_MS: 250,
  /** Text-to-audio models offered in the composer. */
  AUDIO_MODEL_OPTIONS: [AUDIO_MODEL_SA3, AUDIO_MODEL_TANGOFLUX, AUDIO_MODEL_ELEVENLABS],
  /** LLMs offered in the composer. */
  /** OpenAI / Anthropic models are intentionally hidden from the composer menu. */
  LLM_MODEL_OPTIONS: [LLM_MODEL_GEMINI_FLASH, LLM_MODEL_GEMINI_PRO],
  /** Example shown while typing a free-text speech language in the language chip. */
  SPEECH_LANGUAGE_PLACEHOLDER: 'Swiss German',
  /** Scenario card defaults / bounds for composer-created scenes. */
  SCENARIO_LIKELINESS: 9,
  SCENARIO_LIKELINESS_MIN: 1,
  SCENARIO_LIKELINESS_MAX: 10,
  /** Max screenshots model analysis accepts (backend keeps the first 3). */
  MAX_ANALYSIS_SCREENSHOTS: 3,
  IMAGE_ACCEPT: 'image/png,image/jpeg,image/webp',
  /** Composer + menu: the analyzed space title; writing another one re-runs the model analysis. */
  SPACE_TYPOLOGY_LABEL: 'Space typology',
  SPACE_TYPOLOGY_PLACEHOLDER: 'Open-plan office',
  /** Prefix of the typology in the re-analysis context sent to the LLM. */
  SPACE_TYPOLOGY_CONTEXT_PREFIX: 'Space typology: ',
  /** Typology chip after its × : the analysis is redone on send and the LLM names the space again. */
  REANALYZE_LABEL: 'Re-analyze on send',
  /** Longest image / listener name shown on the composer's image chip (px, then ellipsis). */
  IMAGE_CHIP_NAME_MAX_PX: 120,
  /** Composer single source mode: recordings placed as sound sources, no generation. */
  COMPOSER_MODE_LABELS: { scene: 'AI scene', source: 'Single source' },
  SOURCE_AUDIO_ACCEPT: ['audio/*', ...AUDIO_FILE_EXTENSIONS].join(','),
  SOURCE_IMPORT_LABEL: 'Yours',
  /** Pressing a sound chip this long plays it instead of toggling it (ms). */
  SOURCE_HOLD_TO_LISTEN_MS: 250,
  /** Sources go on a circle around the model centre: this fraction of the smaller side, at most SPREAD_MAX_M. */
  SOURCE_SPREAD_RATIO: 0.25,
  SOURCE_SPREAD_MAX_M: 3,
  SOURCE_TITLE_SEPARATOR: ' + ',
  SOURCE_SCENE_ERROR: 'Could not add the sound sources',
  SOURCE_LIBRARY_ERROR: 'Could not load the anechoic recordings',
  TITLE_MAX_CHARS: 32,
  /** Scene bubble right-click menu. */
  SCENE_MENU_TITLE: 'Sound scene',
  SCENE_MENU_RENAME: 'Rename',
  SCENE_MENU_DUPLICATE: 'Duplicate',
  /** Optional footnote at the bottom-left of a scene panel. */
  SCENE_FOOTNOTE_PLACEHOLDER: 'Add a footnote…',
  /** Visible characters (link labels count, their URLs don't). */
  SCENE_FOOTNOTE_MAX_CHARS: 200,
  /** Hard cap on the stored text, URLs included. */
  SCENE_FOOTNOTE_MAX_STORED_CHARS: 2000,
  SCENE_FOOTNOTE_LINK_SHORTCUT: 'Ctrl + K',
  SCENE_FOOTNOTE_LINK_TITLE: 'Link the selected text',
  SCENE_FOOTNOTE_LINK_PLACEHOLDER: 'Paste a link (https://…)',
  SCENE_FOOTNOTE_LINK_APPLY: 'Link',
  SCENE_FOOTNOTE_LINK_INVALID: 'Enter a web address',
  /** Appended to a duplicated scene's title. */
  DUPLICATE_SCENE_SUFFIX: ' (copy)',
  DUPLICATE_SCENE_ERROR: 'Could not duplicate the scene',
  /** Title used when a scene has no name of its own. */
  SCENE_FALLBACK_TITLE: 'Scene',
  /** Waveform-ring bubble icon (scene loudness over its timeline). */
  WAVEFORM_BINS: 40,
  WAVEFORM_INNER_RATIO: 0.36,   // inner radius as a fraction of the bubble radius
  WAVEFORM_MAX_RATIO: 0.40,     // max bar length as a fraction of the bubble radius
  /** Click-vs-drag threshold for click-outside dismissal (px). */
  DISMISS_DRAG_TOLERANCE: 4,
  /** Connector from an expanded bubble to its panel (components/ui/BubbleLink.tsx). */
  LINK_STROKE: 1.5,             // px — line width
  LINK_DOT_RADIUS: 2.5,         // px — end dots on the bubble and panel edges
  LINK_EDGE_INSET: 20,          // px — keeps the panel end clear of its rounded corners
  /** DOM id prefix of bubbles a panel can link back to (bubbleAnchorId). */
  LINK_ANCHOR_PREFIX: 'bubble-anchor-',
  /** DOM id prefix of the panels themselves (bubblePanelId). */
  LINK_PANEL_PREFIX: 'bubble-panel-',
} as const;

/**
 * "Surprise me" scenario control. The stored/backend value stays `likeliness`
 * (1 = unusual … 10 = typical); the UI shows it inverted so higher = more surprising.
 */
export const SCENARIO_SURPRISE = {
  LABEL: 'Surprise me',
  HINT: 'How unexpected the scenario is. Low = everyday, mundane routines; high = unusual but physically possible events.',
} as const;

/** Converts between stored `likeliness` and the displayed "Surprise me" value (self-inverse). */
export function likelinessToSurprise(value: number): number {
  return SIMPLE_MODE.SCENARIO_LIKELINESS_MAX + SIMPLE_MODE.SCENARIO_LIKELINESS_MIN - value;
}

// Scene scope sent to the scenarist (utils/sceneScope.ts areaToOutline): a drawn area becomes a world XY outline.
export const SCENE_SCOPE = {
  /** Height (m) of the zone above the area's lowest vertex. */
  AREA_HEIGHT_M: 3,
  /** XY footprint (m²) below which a drawn area counts as a wall (near-vertical plane). */
  MIN_FOOTPRINT_M2: 0.5,
  /** Margin (m) around a wall area's XY bounding rectangle, so the zone has depth in front of the wall. */
  WALL_MARGIN_M: 1,
} as const;

// Sound groups of a scene (lib/audio/utils/scene-groups.ts). The Shared group is implicit: every card without
// a known group id belongs to it, so scenes saved before groups load as one Shared group.
export const SHARED_SCENE_GROUP_ID = 'shared';
export const SHARED_SCENE_GROUP_NAME = 'Shared';
/** Separator of a group key `<sceneId>::<groupId>` (mute / solo / volume / collapse are scoped by scene). */
export const SCENE_GROUP_KEY_SEPARATOR = '::';
/** Name prefix of a group made from a selection ("Group 1", "Group 2"…). */
export const CUSTOM_SCENE_GROUP_NAME_PREFIX = 'Group';
/** Group fader: an offset (dB) on top of every track level of the group. */
export const SCENE_GROUP_FADER = { MIN_DB: -30, MAX_DB: 6, STEP_DB: 1, DEFAULT_DB: 0 } as const;
/** DOM attributes of a group header that accepts a dropped track head or sound card. */
export const SCENE_GROUP_DROP_ATTR = { GROUP: 'data-scene-group-drop', SCENE: 'data-scene-group-scene' } as const;

// Scene edit chat (store/sceneEditStore.ts, components/sceneEdit/). Limits mirror
// backend/config/constants.py SCENE_EDIT_*.
export const SCENE_EDIT = {
  ENDPOINT: '/api/scene-edit',
  /** Earlier messages sent to the agent as context (backend keeps the last 12). */
  HISTORY_SEND_MAX: 12,
  /** Messages kept on the scene card (and in soundscape.json). */
  HISTORY_SAVE_MAX: 60,
  /** Max characters of one user message. */
  MESSAGE_MAX_CHARS: 2000,
  /** Characters of the scenario narrative sent with the snapshot. */
  SCENARIO_TEXT_MAX_CHARS: 3000,
  /** Model-analysis object groups sent with the snapshot. */
  MAX_OBJECTS: 80,
  /** Default length (s) of an added foley sound when the agent gives none. */
  DEFAULT_SOUND_DURATION_S: 4,
  /** set_density with an interval: first occurrence starts after this fraction of the interval. */
  DENSITY_START_FRACTION: 0.25,
  /** Delay (ms) before the chat list scrolls to a new message (lets it render). */
  SCROLL_DELAY_MS: 30,
  COMPOSER_PLACEHOLDER: 'Ask for a change… e.g. “the background is too loud”',
  EMPTY_HINT: 'Describe a change and it is applied to this scene. Ctrl+Z undoes it.',
  EXAMPLES: [
    'The background is too loud',
    'Add 3 different variants for the footsteps',
    'Add more sounds at the entrance',
  ],
  PHASE_LABELS: {
    planning: 'Planning the edit…',
    applying: 'Applying changes…',
    generating: 'Generating sounds…',
    orchestrating: 'Re-orchestrating the timeline…',
  },
  TITLE: 'Edit with chat',
  NOT_READY: 'Generate the scene first, then edit it here.',
  FAILED: 'The edit could not be planned',
  NO_CHANGES: 'No changes applied.',
} as const;

// Full-width bottom control bar (components/scene/SceneBottomBar.tsx)
export const SCENE_BOTTOM_BAR = {
  HEIGHT: 40,              // px — mirrored by --scene-bottom-bar-height in globals.css
  BUTTON_SIZE: 28,         // px
  ICON_SIZE: 14,           // px
  GROUP_GAP: 4,            // px — between buttons of a group
  PADDING_X: 10,           // px
  Z_INDEX: 210,            // above the docked DAW (200) so popovers from the bar overlay it
  POPOVER_OFFSET: 8,       // px — gap between the bar and its upward popovers
  POPOVER_WIDTH: 300,      // px — shortcuts popover
  POPOVER_MAX_HEIGHT: '70dvh', // shortcuts popover scrolls past this
  /** Slot right of "Timeline" that the expanded DAW dock portals its controls into. */
  DAW_CONTROLS_SLOT_ID: 'scene-bottom-bar-daw-controls',
  /** Object Explorer toggle — Simple-mode SectionHighlight target for materials. */
  OBJECT_EXPLORER_BUTTON_ID: 'scene-bottom-bar-object-explorer',
  /** Play / pause button — anchor of the share-view tutorial's "press play" tip. */
  PLAY_BUTTON_ID: 'scene-play-button',
  /** Shown right of "Timeline" while a newly activated simulation's IRs load during playback. */
  APPLYING_IRS_LABEL: 'Applying acoustics…',
  APPLYING_IRS_TITLE: "Loading the simulation's impulse responses into the convolvers",
  LOADING_SOUNDS_LABEL: 'Loading sounds…',
  LOADING_SOUNDS_TITLE: 'The new scene plays as its sounds arrive; the rest join as they finish loading',
  EXPORTING_LABEL: 'Exporting…',
  EXPORTING_TITLE: 'Rendering the soundscape to an audio file',
  PLAY_ORCHESTRATING_TITLE: 'Play is available once the orchestrator has finished arranging this scene',
} as const;

/** Top-centre `Sounds | Default | Acoustics` radiogroup — anchor of the share-view tutorial's view-mode tip. */
export const VIEW_MODE_TOOLBAR_ID = 'scene-view-mode-toolbar';

// Viewport render styles (bottom-bar dropdown → useSpeckleRenderStyle →
// lib/three/speckle-render-style.ts). Edge values start from Speckle's
// DefaultEdgesPipelineOptions (thickness 1, opacity 0.75, color 0x323232).
export const RENDER_STYLE = {
  GHOST_COLOR: 0xdfe3ea,
  GHOST_OPACITY: 0.18,
  /** Filter-colored surfaces (Acoustics materials, linked objects) in Ghosted — higher so the color reads. */
  GHOST_FILTERED_OPACITY: 0.4,
  WIREFRAME_COLOR: 0x3a3f4b,
  WIREFRAME_OPACITY: 0.85,
  EDGE_OUTLINE_THICKNESS: 1,
  EDGE_OUTLINE_OPACITY: 0.75,
  EDGE_OUTLINE_COLOR: 0x323232,
  POPOVER_WIDTH: 240, // px
  /** Shown in the dropdown while the Sounds view mode owns the lighting. */
  SOUNDS_MODE_NOTE: 'Sounds view uses its own lighting — styles apply in Default & Acoustics.',
} as const;

/** Viewport hover highlight — a screen-space border only (lib/three/speckle-hover-outline.ts). */
export const HOVER_OUTLINE = {
  /** Border colour is `--color-primary` (read at material creation), so hover and selection borders match. */
  WIDTH_PX: 1, // CSS px
  /** Directions the silhouette is shifted in to draw the border (evenly spaced). */
  DIRECTIONS: 8,
  /** Stencil value marking the hovered silhouette (Speckle's own outline uses 0 / 255). */
  STENCIL_REF: 1,
  /** Drawn after every other overlay object. */
  RENDER_ORDER: 10000,
} as const;

export const RENDER_STYLE_OPTIONS: ReadonlyArray<{ value: RenderStyle; label: string; description: string }> = [
  { value: 'rendered', label: 'Rendered', description: 'Shaded with ambient light and edges' },
  { value: 'ghosted', label: 'Ghosted', description: 'See-through surfaces with crisp edges' },
  { value: 'arctic', label: 'Arctic', description: 'White clay with soft shadows' },
  { value: 'wireframe', label: 'Wireframe', description: 'Every mesh triangle edge, see-through' },
];

// In-app bug reports (components/scene/BugReportButton.tsx → POST /api/bug-reports).
// Category ids / size caps mirror BUG_REPORT_* in backend/config/constants.py.
export const BUG_REPORT = {
  CATEGORIES: [
    { id: 'bug', label: 'Bug' },
    { id: 'visual', label: 'Display' },
    { id: 'performance', label: 'Slow' },
    { id: 'idea', label: 'Idea' },
  ],
  MAX_DESCRIPTION_CHARS: 5000,
  LOG_BUFFER_SIZE: 50,              // recent console errors / warnings kept for the report
  LOG_MESSAGE_MAX_CHARS: 500,       // per captured log message
  FAILED_REQUEST_BUFFER_SIZE: 20,   // recent non-OK API responses kept for the report
  NOTIFICATIONS_MAX: 20,            // most recent notifications attached
  POPOVER_WIDTH: 320,               // px
  TEXTAREA_ROWS: 5,
  FLOATING_SIZE: 32,                // px — Simple-mode floating button diameter
  SCREENSHOT_PIXEL_RATIO: 1,
  SCREENSHOT_JPEG_QUALITY: 0.8,
  SUCCESS_AUTOCLOSE_MS: 2500,       // popover closes this long after a successful send
  DRAFT_STORAGE_KEY: 'soundisblue-bug-report-draft',
  /** Elements carrying this attribute are left out of the screenshot. */
  IGNORE_ATTR: 'data-bug-report-ignore',
  Z_INDEX: 215,                     // above the bottom bar (210) and raised panels, below modals
} as const;

// Outline drawn around each sound sphere / listener in a multi-selection
// (lib/three/custom-selection-highlight.ts). Single selections show the gizmo only.
export const CUSTOM_SELECTION_HIGHLIGHT = {
  COLOR_VAR: '--color-warning',
  OPACITY: 0.9,
  RENDER_ORDER: 999,
} as const;

// Keyboard shortcuts — single source of truth for the global handler
// (hooks/useGlobalShortcuts.ts), the hover tips (ui/HoverTip.tsx)
// and the shortcuts popover (scene/SceneShortcutsButton.tsx).
// `keys` uses "Ctrl" for the platform modifier (shown as ⌘ on macOS) and
// " + " between chips.
export type ShortcutGroup = 'Playback' | 'Prompts' | 'Cards' | 'Navigation' | 'Edit';

export interface ShortcutDef {
  keys: string;
  /** Alternative combo shown after "or". */
  altKeys?: string;
  label: string;
  hint?: string;
  group: ShortcutGroup;
}

export const KEYBOARD_SHORTCUTS = {
  PLAY_PAUSE:     { keys: 'Space', label: 'Play / pause', hint: 'Whichever you clicked last: sound card or timeline', group: 'Playback' },
  STOP:           { keys: 'Shift + Space', label: 'Stop', hint: 'Stops playback and rewinds', group: 'Playback' },
  REWIND:         { keys: 'Home', label: 'Go to start', group: 'Playback' },
  MUTE:           { keys: 'M', label: 'Mute / unmute', group: 'Playback' },
  SUBMIT_PROMPT:  { keys: 'Ctrl + Enter', label: 'Generate', hint: 'From any prompt field', group: 'Prompts' },
  NEXT_CARD:      { keys: 'Alt + ↓', label: 'Next sound card', group: 'Cards' },
  PREV_CARD:      { keys: 'Alt + ↑', label: 'Previous sound card', group: 'Cards' },
  COLLAPSE:       { keys: 'Esc', label: 'Collapse card / clear selection', group: 'Cards' },
  DELETE_CARD:    { keys: 'Delete', label: 'Remove expanded sound card', group: 'Cards' },
  FRAME:          { keys: 'F', label: 'Frame selection', hint: 'Whole model when nothing is selected', group: 'Navigation' },
  HIDE_SELECTION: { keys: 'Shift + H', label: 'Hide selection', hint: 'Selected model objects', group: 'Navigation' },
  TOGGLE_SOUNDS_LISTENERS: { keys: 'S', label: 'Show / hide sounds & listeners', hint: 'Same as Settings → Display', group: 'Navigation' },
  SHOW_SHORTCUTS: { keys: '?', label: 'Show shortcuts', group: 'Navigation' },
  UNDO:           { keys: 'Ctrl + Z', label: 'Undo', group: 'Edit' },
  REDO:           { keys: 'Ctrl + Y', altKeys: 'Ctrl + Shift + Z', label: 'Redo', group: 'Edit' },
} as const satisfies Record<string, ShortcutDef>;

export type ShortcutId = keyof typeof KEYBOARD_SHORTCUTS;

export const SHORTCUT_GROUP_ORDER: readonly ShortcutGroup[] = ['Playback', 'Prompts', 'Cards', 'Navigation', 'Edit'];

/** Mouse part a control uses — drives the MouseIcon highlight (ui/MouseIcon.tsx). */
export type MouseControl = 'left' | 'right' | 'wheel';

export interface FpsControlDef {
  label: string;
  keys: string;
  mouse?: MouseControl;
}

/** First-person (FPS) view controls (useSpeckleFPS) — shortcuts popover + first-time FPS help popup. */
export const FPS_CONTROLS: readonly FpsControlDef[] = [
  { label: 'Select', keys: 'Left-click', mouse: 'left' },
  { label: 'Look around', keys: 'Right-drag', mouse: 'right' },
  { label: 'Roll', keys: 'Middle-drag', mouse: 'wheel' },
  { label: 'Focal length', keys: 'Scroll', mouse: 'wheel' },
  { label: 'Rotate view', keys: 'Arrow keys' },
  // utils/listenerNavigation.ts: ↑ ahead, ↓ behind, ← / → sideways, relative to the view
  { label: 'Go to the nearest listener that way', keys: 'Shift + Arrow keys' },
  { label: 'Exit first-person', keys: 'Esc' },
];

/** First-time FPS help popup (components/scene/FpsHelpPopup.tsx). */
export const FPS_HELP_POPUP = {
  WIDTH: 260,        // px
  GAP: 12,           // px — distance from the anchor (left of the FPS bubble row)
  MOUSE_ICON_SIZE: '14px',
  Z_INDEX: 60,
} as const;

/** DAW track head: "can't zoom" hint shown to the right of a track when "Zoom
 *  to entity" is used while locked in first-person view, where the 3D camera
 *  can't move (components/audio/daw/DAWTrackHead.tsx). Reuses the `.fps-hint`
 *  look (components/scene/FpsHelpPopup.tsx). */
export const DAW_FPS_ZOOM_HINT = {
  WIDTH: 220,       // px
  GAP: 10,          // px — distance from the track head's right edge
  Z_INDEX: 999999,  // matches the track-head kebab menu it can appear alongside
  TITLE: 'Zoom unavailable',
  MESSAGE: 'Leave first-person view to zoom to this entity.',
  CLOSE_LABEL: 'Dismiss hint',
} as const;

/** Share view: FPS controls hint above the scene bottom bar (components/scene/FpsControlsHint.tsx). */
export const FPS_CONTROLS_HINT = {
  TITLE: 'First-person view',
  LOCKED: 'Your position is locked at the listener.',
  ARROW_KEYS: ['↑', '↓', '←', '→'],
  GAP: 10,           // px above the bottom bar (or the docked DAW)
  MOUSE_ICON_SIZE: '14px',
  EXIT_ICON_SIZE: 18, // px — the red "Leave FPS view" button, drawn small
  Z_INDEX: 205,      // above the docked DAW (200), below bar popovers (210)
  /** One-time hint id (useOneTimeHint) — closing the strip hides it for good. */
  HINT_ID: 'fps-controls',
  /** DOM id of the listener column's "Leave FPS view" button the strip shrinks into. */
  EXIT_BUTTON_ID: 'fps-exit-button',
  CLOSE_LABEL: 'Hide these controls',
  CLOSE_ANIMATION_MS: 420,
  CLOSE_END_SCALE: 0.04,
  /** "Back to listener view" button beside the exit button (useListenerViewDrift). */
  RESTORE_VIEW_LABEL: 'Back to listener view',
  /** Wait after entering a listener before its saved look direction is taken as the baseline. */
  BASELINE_SETTLE_MS: 400,
  /** Look direction differing from the baseline by more than this (any of yaw/pitch/roll) shows the button. */
  DRIFT_THRESHOLD_RAD: 0.05,
  /** ...or a zoom (focal length) differing by more than this (mm). */
  DRIFT_THRESHOLD_FOCAL_MM: 0.5,
} as const;

/** Share view: first-load numbered coach-mark tour (components/share/ShareTutorial.tsx). */
export const SHARE_TUTORIAL = {
  /** One-time hint id (useOneTimeHint) — the tour shows once per browser. */
  HINT_ID: 'share-tutorial',
  START_DELAY_MS: 1000,    // after the model is loaded, the scenes are known and the visitor first interacted
  /** Window events that count as the visitor's first action (an idle tab never starts the tour). */
  INTERACTION_EVENTS: ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart'],
  ANCHOR_POLL_MS: 250,     // anchor re-measure interval while a tip is shown
  GAP: 14,                 // px — between the tip and its anchor
  WIDTH: 240,              // px
  VIEWPORT_MARGIN: 16,     // px — keep the tip this far inside the window
  POWER_ICON_SIZE: 12,     // px — inline ⏻ glyph in the first tip
  Z_INDEX: 205,            // above the docked DAW (200), below bar popovers (210)
  SKIP_LABEL: 'Hide tutorial (Tour shows it again)',
  PREV_LABEL: 'Previous tip',
  NEXT_LABEL: 'Next tip',
  FINISH_LABEL: 'Finish tutorial',
  ARROW_ICON_SIZE: 14,     // px — previous / next chevrons
  CLOSE_ANIMATION_MS: 380, // hide: the tip shrinks into the bottom bar's Tour button
  CLOSE_SCALE: 0.08,       // tip scale at the end of that animation
  STEPS: {
    /** `afterIcon` follows an inline power glyph (the button in the circle's hover flyout). */
    scene: { title: 'Turn on a sound scene', message: 'Hover a circle and press', afterIcon: ', or just click the circle.' },
    play: { title: 'Then press play', message: 'Listen to the activated sound scene (or press Space).' },
    acoustics: { title: 'Switch acoustic simulations', message: 'Hear how the space changes the sound.' },
    listeners: { title: 'Switch listeners', message: 'Hear the scene from another spot in the model.' },
    viewModes: { title: 'Change the view', message: 'Sounds glows where they play, Default shows the model, Acoustics the surfaces that shape the sound.' },
  },
} as const;

/** Share view: bottom-left scene name, footnote and navigation help (components/share/ShareSceneInfo.tsx). */
export const SHARE_SCENE_INFO = {
  MAX_WIDTH: 320,          // px
  MOUSE_ICON_SIZE: '11px',
  /** Orbit-view navigation (speckle-event-bridge camera remap). */
  NAV_CONTROLS: [
    { label: 'Orbit', mouse: 'right', action: 'drag' },
    { label: 'Pan', mouse: 'wheel', action: 'drag' },
    { label: 'Zoom', mouse: 'wheel', action: 'scroll' },
  ],
  /** First-person view (useSpeckleFPS). */
  FPS_CONTROLS: [
    { label: 'Look', mouse: 'right', action: 'drag' },
    { label: 'Roll', mouse: 'wheel', action: 'drag' },
    { label: 'Zoom', mouse: 'wheel', action: 'scroll' },
  ],
  FPS_LEAVE_KEY: 'Esc',
} as const;

/** Share view: absorption colour key under the view-mode pill in Acoustics mode (components/scene/AbsorptionLegend.tsx). */
export const ABSORPTION_LEGEND = {
  ARIA_LABEL: 'Sound absorption',
  LOW_LABEL: 'Reflective',
  HIGH_LABEL: 'Absorbent',
  TICKS: ['0%', '50%', '100%'],
  TOOLTIP: 'Surface colour = its material’s absorption coefficient α (share of sound energy absorbed, averaged over the octave bands). 0% reflects everything, 100% absorbs everything.',
  /** The ramp of getMaterialColorByAbsorption (utils/utils.ts): start → mid at 0.5 → end, linear RGB. */
  GRADIENT: 'linear-gradient(to right, var(--color-material-start), var(--color-material-mid), var(--color-material-end))',
  WIDTH: 200,      // px
  BAR_HEIGHT: 8,   // px
} as const;

// Hover family (components/ui/HoverTip.tsx): a label, a label with its shortcut, a help card.
export const HOVER_TIP = {
  SHOW_DELAY_MS: 300,
  HIDE_GRACE_MS: 150, // help card only: time to cross the gap from the trigger onto the card
  OFFSET: 8,        // px between trigger and tip
  MAX_WIDTH: 260,   // px — label levels
  HELP_WIDTH: 220,  // px — help card
  VIEWPORT_MARGIN: 8, // px — keep the tip this far inside the window
  TITLE_MAX_CHARS: 48, // longest text shown bold: a lead-in, a first line, or a whole short label
} as const;

/** Separator between key chips in ShortcutDef.keys ("Ctrl + Enter"). */
export const SHORTCUT_KEY_SEPARATOR = ' + ';

// Multi-level dropdown (components/ui/NestedMenu.tsx)
export const NESTED_MENU = {
  WIDTH: 200,              // px — panel min width (styled in globals.css .nested-menu)
  VIEWPORT_MARGIN: 8,      // px — clamp margin
  SUBMENU_GAP: 2,          // px — gap between a row and its submenu
  PADDING_Y: 4,            // px — panel vertical padding (aligns a submenu's first row)
  Z_INDEX: 10000,
} as const;

/** Material chips of the simulation cards (AcousticMaterialChips): chips shown before "+N". */
export const ACOUSTIC_MATERIAL_CHIPS = {
  MAX_VISIBLE: 4,
  /** Chip fill: the material's absorption colour mixed at this % over the card. */
  TINT_PCT: 18,
} as const;

// Byte sizes shared by the IR cache, the performance monitor and the meter.
export const MEMORY_UNITS = {
  BYTES_PER_MB: 1024 * 1024,
  BYTES_PER_SAMPLE: 4, // AudioBuffer channels are Float32
} as const;

// Simulation / listener IR swap (AudioOrchestrator.swapSourceIRs + AmbisonicIRMode.commitSourceIRs).
// The old IRs keep playing while the new set is fetched and decoded; then every
// source crossfades at once, so A/B switches never cut the sound.
export const IR_SWAP = {
  /** Parallel IR downloads + decodes while preparing a swap. */
  FETCH_CONCURRENCY: 6,
  /** Old→new IR send crossfade (s). The old bank's reverb tail keeps decaying after it. */
  CROSSFADE_S: 0.12,
  /** Old banks are disposed after the fade plus their IR length, capped here (ms). */
  TAIL_RELEASE_MAX_MS: 4000,
  /** Extra wait after the fade before disconnecting the old send (ms). */
  LINK_DISCONNECT_MARGIN_MS: 50,
  /** The "applying IRs" indicator only appears when a swap takes longer than this (ms). */
  SPINNER_DELAY_MS: 150,
} as const;

// IR file downloads retry a network-level failure ("Failed to fetch": connection reset,
// backend briefly unreachable). HTTP error responses are never retried.
export const IR_FETCH_RETRY = {
  RETRIES: 2,
  /** Wait before the first retry (ms); doubles for each later one. */
  BASE_DELAY_MS: 500,
} as const;

// Why an IR thumbnail stayed empty (tooltip of its failed state). A request with no response
// at all after the retries is most often an ad or tracker blocker in the browser.
export const IR_LOAD_ERROR = {
  NO_RESPONSE:
    'The browser could not download this IR. An ad or tracker blocker may be stopping it: allow this site in the blocker, then click to retry.',
  FAILED: 'This IR could not be loaded. Click to retry.',
} as const;

// Decoded simulation-IR cache budget (lib/audio/utils/ir-cache.ts). It keeps compared
// simulations instant to switch back to; IRs were not what crashed the tab, so "Auto" is
// generous and sized from the browser's coarse device RAM (navigator.deviceMemory,
// Chromium only). Advanced settings → Rendering → "IR memory" overrides it.
export const IR_CACHE = {
  MB_PER_GB: 64,
  MIN_MB: 256,
  MAX_MB: 1024,
  /** Budget when the browser does not report device memory (Firefox, Safari). */
  DEFAULT_MB: 512,
  /** Advanced-settings choices ('auto' = the RAM-sized default above). */
  SETTING_OPTIONS: [
    { value: 'auto', label: 'Auto' },
    { value: '256', label: '256 MB' },
    { value: '512', label: '512 MB' },
    { value: '1024', label: '1 GB' },
    { value: '2048', label: '2 GB' },
  ],
  SETTING_LABEL: 'IR memory',
  SETTING_HINT: "Decoded impulse responses kept for instant switching back between simulations. Auto sizes it from this computer's memory; lower it on a weak machine.",
} as const;

// Performance meter + shared monitor (lib/diagnostics/performance-monitor.ts,
// components/scene/performance/*). Edit mode only. Thresholds are tuned below the
// values measured before a share-view crash on a very large model; no colours here
// (levels map to --color-success / --color-warning / --color-error in globals.css).
export const PERFORMANCE_METER = {
  SAMPLE_INTERVAL_MS: 1000,
  /** Sparkline length (samples). */
  HISTORY_LENGTH: 60,
  PEAK_HOLD_MS: 3000,
  /** Peak tick fall per second after the hold (fraction of full scale). */
  PEAK_DECAY_PER_S: 0.1,
  /** Fast-attack / slow-release smoothing of the displayed value (EMA factors). */
  SMOOTH_RISE: 0.6,
  SMOOTH_FALL: 0.2,
  /** A level only drops back once the value is this fraction below its threshold. */
  HYSTERESIS: 0.05,
  /** Long tasks / frame gaps shorter than this are not stalls (ms). */
  STALL_MS: 50,
  /** Window for worst stall, long tasks and shader recompiles (ms). */
  STALL_WINDOW_MS: 10000,
  /** A jump of more than this between wall-clock and audio-clock progress counts as a dropout (ms). */
  XRUN_DRIFT_MS: 20,
  XRUN_WINDOW_MS: 30000,
  /**
   * Memory thresholds scale with the TAB's ceiling, not the machine: Chrome kills a
   * renderer ("Aw, Snap") at a per-tab limit whatever the RAM (jsHeapSizeLimit ≈ 4.1 GB
   * here, on a 32 GB machine). Measured: the first crash happened at ~1.6 GB heap, but a
   * later stress test peaked at the same ~1.65 GB WITHOUT crashing once the shader
   * recompiles and overlapping IR swaps were fixed — that crash was a main-thread / GPU
   * stall, not heap exhaustion. So amber (40 %) is "heavy but measured safe" and red
   * (60 % ≈ 2.5 GB) is genuinely past anything observed. DEFAULT_TAB_LIMIT_MB where the
   * browser hides the heap; on a small machine red is also capped to a share of its RAM.
   */
  MEMORY: {
    WARN_FRACTION: 0.4,
    CRIT_FRACTION: 0.6,
    DEFAULT_TAB_LIMIT_MB: 4096,
    DEVICE_CRIT_FRACTION: 0.25,
    MB_PER_GB: 1024,
  },
  /** Amber / red thresholds per metric (value units in the comments). */
  THRESHOLDS: {
    STALL_MS: { WARN: 100, CRIT: 500 },           // worst main-thread block in the window
    FPS: { WARN: 30, CRIT: 15 },                  // below = worse
    CONVOLVERS: { WARN: 40, CRIT: 60 },           // ConvolverNodes alive
    IR_LOADS: { WARN: 2, CRIT: 3 },               // IR swaps preparing at once (peak per sample)
    NEW_PROGRAMS: { WARN: 1, CRIT: 5 },           // shaders compiled in the window
    XRUNS: { WARN: 1, CRIT: 5 },                  // dropouts in the xrun window
  },
  /** Strip / panel geometry (px). */
  STRIP_BAR_WIDTH: 32,
  PANEL_WIDTH: 280,
  SPARK_WIDTH: 48,
  SPARK_HEIGHT: 12,
  /** Below this viewport width the strip shows only the headroom dot (px). */
  COMPACT_BELOW_PX: 1100,
  LABELS: { mem: 'MEM', cpu: 'CPU', dsp: 'DSP', gpu: 'GPU', xrun: 'XRUN' },
  TITLES: {
    mem: 'Memory the app holds: JS heap + impulse responses + convolver filters',
    cpu: 'Main thread: worst freeze in the last 10 s and frame rate',
    dsp: 'Audio: convolvers running and impulse-response sets loading',
    gpu: 'Graphics: shader recompiles in the last 10 s (a recompile freezes big models)',
    xrun: 'Audio dropouts in the last 30 s',
  },
  HEADROOM_WORDS: { ok: 'OK', warn: 'Tight', crit: 'Critical', na: '—' },
  BUTTON_TITLE: 'Performance meter',
  HIDE_TITLE: 'Hide meter',
  REDUCE_PANEL_TITLE: 'Reduce to the bar',
  AUDIO_ONLY_NOTE: 'audio only — this browser does not report heap memory',
  NOT_SUPPORTED_NOTE: 'not available in this browser',
} as const;

// Emergency guard (lib/diagnostics/emergency-guard.ts). The last resort before a crash:
// release IR memory, cancel the IR swap in progress and pause playback until the tab
// recovers. Thresholds sit above the performance meter's red so ordinary switches
// never trigger it — sound keeps playing in every normal situation.
export const EMERGENCY_GUARD = {
  SAMPLE_INTERVAL_MS: 1000,
  /** Estimated app memory above this multiple of the meter's red, for CONSECUTIVE_SAMPLES. */
  CRITICAL_MEMORY_FACTOR: 1.25, // ≈ 75 % of the tab heap limit
  CONSECUTIVE_SAMPLES: 2,
  /** Main-thread blocks this long, STALL_REPEAT_COUNT times within STALL_REPEAT_WINDOW_MS. */
  CRITICAL_STALL_MS: 1000,
  STALL_REPEAT_COUNT: 2,
  STALL_REPEAT_WINDOW_MS: 10000,
  /** Healthy samples in a row before playback resumes. */
  RECOVERY_SAMPLES: 3,
  /** IR cache budget after an emergency (fraction of the RAM-sized default). */
  IR_BUDGET_SCALE_AFTER: 0.5,
  RECOVERING_MESSAGE: 'Running low on memory — playback paused while the app recovers.',
  RECOVERED_MESSAGE: 'Recovered — playback resumed.',
} as const;

// Scene reload (lib/three/scene-reload-tracker.ts + hooks/useSceneReloadPause.ts): a scene
// switch that replaces the sound set pauses playback briefly, resumes once the scene is
// "safe enough" and keeps the progress widget until every sound is in (late sounds join
// mid-clip through Transport.handleSourceAdded).
export const SCENE_RELOAD = {
  /** Resume once this share of the new scene's sounds has loaded. */
  RESUME_FRACTION: 0.5,
  /** Resume at the latest after this long, however many sounds are in (ms). */
  RESUME_AFTER_MS: 3000,
} as const;

// Crash reporter (lib/diagnostics/crash-reporter.ts): always-on, silent heartbeat per tab;
// a heartbeat that stopped without a clean pagehide is reported on the next load as a
// crash to the backend client-diagnostics log (backend/data/logs/client_diagnostics.jsonl).
export const CLIENT_DIAGNOSTICS = {
  SESSION_KEY_PREFIX: 'soundisblue-alive:',
  HEARTBEAT_MS: 5000,
  /** A heartbeat older than this belongs to a dead session (live tabs refresh every HEARTBEAT_MS). */
  STALE_MS: 20000,
  /** Same for a tab that was hidden at its last beat (background tabs barely run timers). */
  HIDDEN_STALE_MS: 6 * 60 * 60 * 1000,
} as const;

// Viewer crash recovery (components/scene/ViewerRecoveryPanel.tsx). A browser renderer
// crash ("Aw, Snap") kills the whole tab and cannot be caught; these cover what can:
// a lost WebGL context and a render error inside the 3D scene.
export const VIEWER_RECOVERY = {
  RELOAD_LABEL: 'Reload 3D view',
  CONTEXT_LOST_TITLE: 'The 3D view stopped',
  CONTEXT_LOST_MESSAGE: 'The graphics card reset the 3D view (often a lack of graphics memory on very large models). Sound keeps playing; reload the view to continue.',
  RENDER_ERROR_TITLE: 'The 3D scene hit an error',
  RENDER_ERROR_MESSAGE: 'Your work is saved. Reload the 3D view to continue.',
  /** Characters of the error stack sent to the backend log. */
  STACK_CHARS: 2000,
} as const;

// App-level error fallback (components/ui/AppErrorPanel.tsx, app/error.tsx, app/global-error.tsx).
export const APP_ERROR = {
  TITLE: 'Something went wrong',
  MESSAGE: 'This part of the app hit an error. Your work is saved; try again or reload the page.',
  RETRY_LABEL: 'Try again',
  RELOAD_LABEL: 'Reload page',
} as const;

// Local models (lib/model/): objects are grouped into K = clamp(ceil(triangles / TRIANGLES_PER_CHUNK +
// objects / OBJECTS_PER_CHUNK), MIN, MAX) buckets, one viewer subtree each. An in-place update reloads only the changed buckets.
export const MODEL_CHUNK = {
  TRIANGLES_PER_CHUNK: 150_000,
  /** Reloads as slowly as TRIANGLES_PER_CHUNK triangles (viewer spike report, 2026-12-14). */
  OBJECTS_PER_CHUNK: 1_800,
  MIN_CHUNKS: 1,
  MAX_CHUNKS: 16,
} as const;

// Binary mesh formats of local models (lib/model/mesh-format.ts; backend utils/model_mesh.py).
export const MODEL_MESH = {
  MAGIC: 'SBM1',
  /** Raw bytes of a mesh hash in a batch response (32 hex characters). */
  HASH_BYTES: 16,
  /** A batch download is split so that no response exceeds this. */
  BATCH_MAX_BYTES: 64 * 1024 * 1024,
} as const;

// Node types and root naming of a local model's tree (lib/model/).
export const MODEL_TREE = {
  ROOT_TYPE: 'Speckle.Core.Models.Collection',
  LAYER_TYPE: 'Speckle.Core.Models.Collections.Layer',
  OBJECT_TYPE: 'Objects.Geometry.Mesh',
  ROOT_ID_PREFIX: 'model:',
  DEFAULT_ROOT_NAME: 'Model',
} as const;

/** HTTP status of an upload refused because the user's model storage is full. */
export const STORAGE_FULL_STATUS = 507;

/** Model storage of the user (components/scene/StorageDialog.tsx, StorageUsageLine.tsx). The server sets the limit. */
export const MODEL_STORAGE = {
  /** Used share of the limit from which the usage line warns. */
  WARNING_FRACTION: 0.9,
  DIALOG_WIDTH: '34rem',
  PROJECT_WARNING: 'A project goes with all its versions, sounds and results.',
} as const;

// Chunked upload of a model file and its import job (lib/model/model-upload.ts). The server sets the part size.
export const MODEL_UPLOAD = {
  /** Parts sent at once: leaves room for polling and the event stream (6 connections per host on HTTP/1.1). */
  PART_CONCURRENCY: 3,
  /** Extra attempts after a network error or a temporary server error. */
  RETRIES: 4,
  /** Wait before the first retry; doubles for each later one, up to the maximum. */
  BASE_DELAY_MS: 1_000,
  MAX_DELAY_MS: 10_000,
  JOB_POLL_INTERVAL_MS: 1_000,
} as const;

// Event stream of a project (lib/model/project-events.ts; event names: backend PROJECT_EVENT_*).
export const PROJECT_EVENTS = {
  HEAD: 'model.head',
  REVISION: 'model.revision',
  /** Only event of a refused stream: the server has no room for one more, or the user has too many open. */
  BUSY: 'busy',
  /** Asking again after a refusal waits the server's `retry_ms` plus up to this share of it, at random. */
  BUSY_JITTER: 0.5,
  /** Wait when a refusal does not say. */
  BUSY_RETRY_FALLBACK_MS: 30_000,
  /** Shown while the stream is refused (`ModelNotices`); saving, playing and editing go on as usual. */
  BUSY_NOTICE: {
    server_busy:
      'Many people are using Sound is blue right now. Live updates from your other tabs and devices are paused and will resume by themselves. Your work is saved as usual.',
    too_many_tabs:
      'This project is open in too many tabs. Live updates are paused in this one; close another tab and they resume.',
  } satisfies Record<ProjectBusyReason, string>,
  /** Revisions arriving within this window are handed on as one, the newest. */
  BURST_WINDOW_MS: 200,
  /** Wait before the first reconnect; doubles for each later one, up to the maximum. */
  BASE_DELAY_MS: 1_000,
  MAX_DELAY_MS: 30_000,
} as const;

// Revisions this browser already opened, per project ("vN was loaded" shows once).
export const MODEL_REVISIONS_SEEN = {
  STORAGE_KEY: 'soundisblue-seen-model-revisions',
  MAX_PER_PROJECT: 200,
} as const;

// Opening a project of the local model store by URL (hooks/useProjectSession.ts).
export const LOCAL_PROJECT = {
  QUERY_PARAM: PROJECT_QUERY_PARAM,
  /** What page links named before projects; nothing reads it any more. */
  OLD_MODEL_QUERY_PARAM,
  OLD_MODEL_LINK:
    'This link points to a model from before projects. Open a project from the list or upload the model again.',
  NOT_FOUND: 'This project does not exist or belongs to someone else.',
  OPEN_FAILED: 'The project could not be opened',
  CREATE_FAILED: 'The project could not be created',
  RENAME_FAILED: 'The project could not be renamed',
  MISSING_AUDIO: 'saved sound file(s) could not be found on the server and were skipped.',
  DELETE_FAILED: 'The project could not be deleted',
  ADDED_TO_LIST: 'was imported as a new project. Open it from the project list.',
  /** Extension of a project file (backend PROJECT_ARCHIVE_EXTENSION). */
  FILE_EXTENSION: '.sibproj',
  DELETE_WARNING: 'Its model versions, sounds and results are deleted and cannot be restored.',
  EXPORTING: 'Exporting',
  EXPORT_QUEUED: 'Waiting to export',
  EXPORT_FAILED: 'The project could not be exported',
  EXPORT_NOT_SAVED: 'The latest changes could not be saved, so nothing was exported.',
  EXPORT_SKIPPED: 'file(s) of the project are not in the exported file',
  DEFAULT_NAME: 'Untitled project',
  MODEL_LOAD_FAILED: 'The model could not be loaded',
} as const;

/** Saving the open project's scene (`lib/project/scene-saver.ts`). */
/** Sounds per POST /api/reprocess-sounds (backend REPROCESS_SOUNDS_MAX); a longer list is sent in parts. */
export const REPROCESS_BATCH_SIZE = 50;

export const SCENE_SAVE = {
  /** Autosave waits this long after the last change. */
  AUTOSAVE_DELAY_MS: 3000,
  /** Saves tried when the content keeps changing while everything must be on the server. */
  FLUSH_ATTEMPTS: 2,
  /** 429 of a save: another save of this user is still on the server (backend SCENE_SAVE_WAIT_S). */
  BUSY_STATUS: 429,
  /** Quiet retries of a save the server was too busy for, and the wait before each. */
  BUSY_RETRY_ATTEMPTS: 3,
  BUSY_RETRY_DELAY_MS: 2000,
  FAILED: 'The project could not be saved',
  MEDIA_MISSING: 'A sound or image could not be uploaded. It is tried again with the next save.',
  /** The save answered `media_skipped`: the account's space is full (backend services/media_quota.py). */
  MEDIA_SKIPPED:
    'The scene is saved, but new sounds are not kept: your space is full. Delete projects to make room, or the new sounds are lost after 24 hours.',
  CONFLICT_TITLE: 'This project was saved somewhere else',
  CONFLICT_TEXT:
    'Another tab or device saved this project after you opened it here. Keep one of the two versions; the other one is lost.',
  CONFLICT_LOAD: 'Load the saved version',
  CONFLICT_OVERWRITE: 'Keep mine and overwrite',
} as const;

/** Login, session renewal and the account gate (`components/auth/`, `services/backendFetch.ts`). */
export const AUTH = {
  /** Our session cookie lives 12 h: an active tab renews it after 11, before media elements start failing. */
  RENEW_AFTER_MS: 11 * 60 * 60 * 1000,
  /** How often an open tab looks at the age of its session. */
  RENEW_CHECK_INTERVAL_MS: 60 * 1000,
  /** Wait after a renewal ahead of time that did not work, before the next try. */
  RENEW_RETRY_MS: 5 * 60 * 1000,
  /** When this browser last exchanged a Clerk token for our cookie (localStorage, ms since epoch). */
  SESSION_STARTED_STORAGE_KEY: 'soundisblue-auth-session-at',
  /** The Clerk session our cookie was made from: another one means another login, so the cookie is exchanged. */
  CLERK_SESSION_STORAGE_KEY: 'soundisblue-auth-clerk-session',
  /** The last account signed in on this browser (localStorage): another one clears the per-user keys. */
  LAST_USER_STORAGE_KEY: 'soundisblue-last-user-id',
  /** Clerk's script that has not loaded by then is unreachable: the gate and the login page say so, with Try again. */
  CLERK_LOAD_TIMEOUT_MS: 20 * 1000,
  /** Waits before each new try of a renewal that failed for a temporary reason (offline, 429, 5xx); the last repeats. */
  RENEW_RETRY_DELAYS_MS: [5 * 1000, 15 * 1000, 30 * 1000, 60 * 1000],
  /** Web Lock held around an exchange, so the tabs of a browser never exchange in turn. */
  RENEW_LOCK_NAME: 'soundisblue-session-renewal',
  /** A page still here this long after it asked to leave stayed (the user cancelled "Leave site?"). */
  LEAVE_CANCEL_RESET_MS: 5 * 1000,
  /** sessionStorage: when this tab last reloaded into the gate's explanation (a 403 blocked / deleting). */
  GATE_RELOAD_STORAGE_KEY: 'soundisblue-auth-gate-reload',
  /** sessionStorage: when this tab last reloaded because Cloudflare Access answered instead of the backend. */
  ACCESS_RELOAD_STORAGE_KEY: 'soundisblue-auth-access-reload',
  /** One reload per reason within this time: a second one would be a loop. */
  RELOAD_GUARD_MS: 60 * 1000,
  /** sessionStorage: the auth mode last read, so a page outside Clerk mode opens without waiting for it. */
  AUTH_MODE_STORAGE_KEY: 'soundisblue-auth-mode',
  /** The auth-config request gives up after this long. */
  CONFIG_TIMEOUT_MS: 8 * 1000,
  /** Waits between tries of the auth config while "Connecting…" shows (a backend restart takes up to a minute). */
  CONFIG_RETRY_DELAYS_MS: [1000, 2000, 4000, 8000, 15 * 1000, 15 * 1000, 15 * 1000],
  /** Then the unreachable panel shows and the config is tried again this often. */
  CONFIG_UNREACHABLE_RETRY_MS: 15 * 1000,
  /** Sign-out waits this long for the scene to be saved before it asks what to do. */
  LOGOUT_SAVE_TIMEOUT_MS: 10 * 1000,
  CHECKING: 'Checking your login…',
  CONNECTING: 'Connecting…',
  RENEW_RETRYING: 'Your login could not be renewed. It is tried again in a moment.',
  LOGOUT_UNSAVED_TITLE: 'Sign out without saving?',
  LOGOUT_UNSAVED_TEXT: 'Your latest changes could not be saved. If you sign out now, they are lost.',
  LOGOUT_UNSAVED_CONFIRM: 'Sign out anyway',
  ACCOUNT_TITLE: 'Account',
  SIGN_OUT: 'Sign out',
  SIGN_IN_AGAIN: 'Sign in again',
  TRY_AGAIN: 'Try again',
  /** The notice over the app on a first login: "By using Sound is blue you accept the <terms> and the <privacy>." */
  TERMS_NOTICE_BEFORE: 'By using Sound is blue you accept the ',
  TERMS_NOTICE_BETWEEN: ' and the ',
  TERMS_NOTICE_AFTER: '.',
  TERMS_NOTICE_OK: 'OK',
  TERMS_LINK: 'Terms of use',
  PRIVACY_LINK: 'Privacy notice',
  DOCS_LINK: 'Docs',
  /** sessionStorage: what a signed-out visitor typed in the scene composer, kept for the trip through sign-up. */
  GUEST_DRAFT_STORAGE_KEY: 'soundisblue-guest-draft',
  /** The speech language of a restored draft is cut to this many characters (it is free text). */
  GUEST_DRAFT_MAX_TEXT_CHARS: 100,
  /** The bottom bar's button for a signed-out visitor, and its tooltip. */
  SIGN_UP_BUTTON: 'Sign up',
  SIGN_UP_BUTTON_TITLE: 'Sign up to use Sound is blue',
  /** The prompt a signed-out visitor gets when an action needs the server (generating, uploading, saving…). */
  SIGN_UP_PROMPT_TITLE: 'Create a free account',
  SIGN_UP_PROMPT_TEXT: 'Sign up to generate scenes and save your work. It takes a minute.',
  SIGN_UP_PROMPT_SIGN_UP: 'Sign up',
  SIGN_UP_PROMPT_SIGN_IN: 'Sign in',
  SIGN_UP_PROMPT_CANCEL: 'Cancel',
  SIGN_UP_PROMPT_TERMS_BEFORE: 'By signing up you accept the ',
} as const;

/** What the account gate says when it cannot open the app, and what the user can do next. */
export const AUTH_PROBLEMS = {
  blocked: {
    title: 'This account is blocked',
    text: 'You cannot use the app with this account. Sign out to use another one.',
  },
  deleting: {
    title: 'This account is being deleted',
    text: 'Its projects are being removed. Sign out to use another account.',
  },
  email_unverified: {
    title: 'Your email address is not verified',
    text: 'Verify your email address with the link Clerk sent you, then try again.',
  },
  email_in_use: {
    title: 'This email address belongs to another account',
    text: 'Sign out, then sign in with the account that already uses this address.',
  },
  email_not_allowed: {
    title: 'Use a permanent email address',
    text: 'Temporary mailboxes are not accepted. Sign out, then sign up with an address you keep.',
  },
  network_signup_limit: {
    title: 'Too many new accounts from this connection today',
    text: 'Try again tomorrow, or sign out and use the account you already have.',
  },
  rate_limited: {
    title: 'Too many attempts',
    text: 'Wait a minute, then try again.',
  },
  unreachable: {
    title: 'The server cannot be reached',
    text: 'Check your connection, then try again.',
  },
  refused: {
    title: 'You could not be signed in',
    text: 'Try again, or sign out and sign in once more.',
  },
} as const;

/**
 * Free accounts (Clerk mode): what is locked and why (`hooks/usePlan.ts`, `components/ui/PlanLock.tsx`), the scene
 * generations left, and the access request. Members, and the cloudflare and dev modes, never see any of it.
 */
export const PLAN = {
  /** The one line every locked control shows and says to a screen reader. */
  LOCKED: 'Part of full accounts',
  /** Models a free account always uses, whatever a picker or a saved scene names (the backend's free defaults). */
  FREE_MODELS: {
    llmModel: DEFAULT_LLM_MODEL,
    audioModel: AUDIO_MODEL_SA3,
    ttsModel: DEFAULT_TTS_MODEL,
  },
  /**
   * Simulation card types a free account may still add: Resonance runs in the browser, and importing impulse
   * responses uploads files to its own space (its storage limit and daily tool allowance apply). The others are
   * shown locked.
   */
  FREE_SIMULATION_TYPES: ['resonance', 'import-irs'],
  /** What each locked feature is, after "Part of full accounts:". */
  FEATURES: {
    import: 'importing models and project files',
    versions: 'model versions',
    analysis: 'model analysis',
    simulation: 'acoustic simulations',
    directivity: 'source directivities',
    sceneEdit: 'editing a scene by prompt',
    customVoices: 'custom voices',
    singlePrompt: 'sounds outside a scene',
    transform: 'Stable Audio restyle and inpaint',
    soundEvents: 'sound event detection',
    models: 'choosing the AI models',
  },
  IMPORT_DROP_REFUSED: 'Importing models and project files is part of full accounts.',
  FIRST_START_HINT: 'A generation is used once the scenario is written.',
  NO_GENERATIONS_LEFT: 'You have used all your scene generations.',
  EXISTING_STAY: 'Your scenes stay usable: play, mix, edit, share and export them as before.',
  RUNNING: 'A scene is being generated. Wait until it is done to start the next one.',
  /** The action of every entry point (account page, scene credits, locked controls). */
  REQUEST_FULL_ACCOUNT: 'Request a full account',
  /** Where the action was: it is not offered again, and says so. */
  REQUEST_ALREADY_SENT: 'Request sent: we will reply by email',
  /** The same, short, after a lock sentence. */
  REQUEST_SENT_SHORT: 'Request sent',
  REQUEST_TITLE: 'Request a full account',
  REQUEST_TEXT: 'Say in a few words what you would like to do. The administrator reads every request.',
  REQUEST_PLACEHOLDER: 'What I would like to use Sound is blue for…',
  REQUEST_SEND: 'Send request',
  REQUEST_SENT: 'Your request was sent. We will reply by email.',
  REQUEST_FAILED: 'Your request could not be sent. Try again.',
  REQUEST_MAX_CHARS: 1000,
  /**
   * After a scene stopped or failed the backend gives the generation back a moment later: the account is read again
   * after each wait while it still says one runs (about 30 s in all).
   */
  SETTLE_DELAYS_MS: [500, 1000, 2000, 4000, 8000, 8000, 8000],
} as const;

/** "2 of 3 generations left". */
export const generationsLeftLabel = (left: number, limit: number): string =>
  `${left} of ${limit} generation${limit === 1 ? '' : 's'} left`;

/** The account page (/account). */
export const ACCOUNT_PAGE = {
  TITLE: 'Your account',
  OPEN_APP: 'Open the app',
  SECTION_ACCOUNT: 'Account',
  SECTION_PROFILE: 'Email and devices',
  SECTION_GENERATIONS: 'Generations',
  SECTION_STORAGE: 'Storage',
  SECTION_PROJECTS: 'Projects',
  SECTION_DELETE: 'Delete account',
  EMAIL: 'Email',
  PLAN: 'Plan',
  MEMBER_SINCE: 'Member since',
  PLAN_NAMES: { free: 'Free', member: 'Full account' },
  PROFILE_LOADING: 'Loading your login details…',
  MEMBER_GENERATIONS: 'Your account has no limit on scene generations.',
  STORAGE_FAILED: 'The storage use could not be read.',
  STORAGE_MANAGE: 'Free up space',
  PROJECTS_TEXT:
    'Open a project to continue in the app. To keep a copy, choose Export project file in its menu: it saves a .sibproj file.',
  DELETE_TEXT:
    'This removes your account, every project, model, sound and share link, and your login. It cannot be undone.',
  DELETE_BACKUPS: 'Backups keep copies for up to 12 months, then they are gone too.',
  DELETE_KEPT: 'A coded form of your email address is kept for 12 months to prevent repeated free accounts.',
  DELETE_EXPORT_FIRST: 'Export the projects you want to keep first.',
  DELETE_CONFIRM_LABEL: 'Type your email address to confirm',
  DELETE_BUTTON: 'Delete my account',
  DELETING: 'Deleting…',
  DELETE_STARTED: 'Your account is being deleted. You are signed out now.',
  DELETE_NOT_FRESH: 'For your safety, sign in again, then delete the account within 10 minutes.',
  DELETE_FAILED: 'The account could not be deleted. Try again.',
  /** Clerk's own profile also offers to delete the login: ours removes the data too, so it replaces Clerk's. */
  CLERK_DELETE_SUPERSEDED: 'To delete your account, use Delete account below.',
} as const;

/** The administration page (/admin). */
export const ADMIN_PAGE = {
  TITLE: 'Administration',
  NOT_FOUND_TITLE: 'Page not found',
  NOT_FOUND_TEXT: 'There is nothing at this address.',
  LOAD_FAILED: 'This could not be loaded. Try again.',
  SECTION_OVERVIEW: 'Today',
  SECTION_USERS: 'Users',
  SECTION_REPORTS: 'Reports',
  USERS_TOTAL: 'Users',
  USERS_FREE: 'Free',
  USERS_MEMBER: 'Full accounts',
  USERS_BLOCKED: 'Blocked',
  TODAY_GENERATIONS: 'Generations',
  TODAY_CLIPS: 'Sound clips',
  TODAY_SPEECH: 'Speech lines',
  TODAY_SIGNUPS: 'Sign-ups',
  FREE_PER_DAY: 'Free generations a day, all users',
  SEARCH: 'Search by email or name',
  NO_USERS: 'No user matches.',
  LOAD_MORE: 'Show more',
  ACCESS_REQUEST: 'Access request',
  PROJECTS: 'Projects',
  USED: 'Generations used',
  EXTRA: 'Extra generations',
  SAVE: 'Save',
  MAKE_MEMBER: 'Make full account',
  MAKE_FREE: 'Make free',
  BLOCK: 'Block',
  UNBLOCK: 'Unblock',
  BLOCK_CONFIRM: (email: string) => `Block ${email}? They are signed out and cannot sign in until you unblock them.`,
  MEMBER_CONFIRM: (email: string) => `Make ${email} a full account? They can import models, simulate and use every tool.`,
  FREE_CONFIRM: (email: string) =>
    `Make ${email} a free account? Their projects stay, but importing, simulations and the members' tools are locked.`,
  CHANGE_FAILED: 'The change could not be saved.',
  NO_REPORTS: 'No reports.',
  CLOSE: 'Close',
  REVOKE_AND_CLOSE: 'Revoke link and close',
  REVOKE_CONFIRM: (project: string) => `Revoke the share link of "${project}"? Anyone who has it can no longer open it.`,
  LINK_REVOKED: 'Link revoked',
  CLOSED: 'Closed',
  REPORT_REASONS: {
    illegal: 'Illegal content',
    privacy: 'Privacy',
    copyright: 'Copyright',
    other: 'Other',
  },
} as const;

/** "Make your own" and "Report" in the public share view (`components/share/ShareActions.tsx`). */
export const SHARE_ACTIONS = {
  MAKE_YOUR_OWN: 'Make your own',
  MAKE_YOUR_OWN_TITLE: 'Open Sound is blue in a new tab',
  REPORT: 'Report',
  REPORT_TITLE: 'Report this project',
  REPORT_TEXT: 'Tell us what is wrong with this shared project. We review every report.',
  REPORT_REASON: 'Reason',
  REPORT_DETAILS: 'Details (optional)',
  REPORT_SEND: 'Send report',
  REPORT_SENT: 'Thank you. Your report was sent.',
  REPORT_FAILED: 'The report could not be sent. Try again.',
  REPORT_TOO_MANY: 'Too many reports from this connection. Try again later.',
  REPORT_MAX_CHARS: 1000,
} as const;

/** Who runs the service, as the terms of use and the privacy notice name it. */
export const LEGAL = {
  OPERATOR: 'Gramazio Kohler Research, ETH Zurich',
  CONTACT_EMAIL: 'tbouizargan@ethz.ch',
  MINIMUM_AGE: 18,
} as const;

/** The Stability AI notice where Stable Audio generates sounds and on the docs (licence: public/assets/licenses). */
export const STABILITY_NOTICE = {
  TEXT: 'Powered by Stability AI',
  LICENSE_URL: '/assets/licenses/NOTICE.txt',
  LICENSE_LABEL: 'Licence',
} as const;

/**
 * A space split into zones (plan 2026-12-18 § Design 5): the zones step of the scene pipeline, one pipeline slot per
 * kept zone (`ScenarioConfig.zoneRuns`) and the Shared group's beds (`utils/sceneZones.ts`, `utils/zonePrompts.ts`).
 */
export const SCENE_ZONES = {
  /** The zones step asks only from this many zones (the analysis sends 2-6). */
  MIN_ZONES: 2,
  /** Shared-beds agent (members only): an LLM io job polled like the other agents. */
  SHARED_BEDS_PATH: '/api/shared-beds',
  /** LLM job kind of the shared-beds agent (job meta, recovery). */
  SHARED_BEDS_JOB_KIND: 'shared_beds',
  /** Zones step: its label, and its weight in the progress ring (it only waits for the user's choice). */
  STEP_LABEL: 'Split into zones',
  STEP_WEIGHT: 0,
  /** Bubble status while the run waits for the zones decision. */
  AWAITING_STATUS: 'Choose the zones',
  /** Card status while the zone scenarios are written. */
  SCENARIOS_STATUS: 'Imagining a scenario per zone…',
  /** Prompt id prefix of a Shared-group bed card. */
  SHARED_BED_PROMPT_PREFIX: 'shared-bed-',
  /** Run error when a split scene ends with a zone still missing its scenario or sounds (the bubble offers Resume). */
  UNFINISHED_ZONES_ERROR: 'Some zones have no sounds yet: Resume to retry them',
  /** Zone labels over the 3D view on the zones step: above the viewer, below the Simple-mode bubbles and panels (25). */
  LABEL_Z_INDEX: 20,
} as const;

/** The scene panel's sound list: zone tint, repeated-title hints and the one-line scene summary. */
export const SCENE_PANEL_LIST = {
  /** Between a repeated card title and what tells it apart ("crowd murmur · Table 3"). */
  TITLE_HINT_SEPARATOR: ' · ',
  /** Between the parts of the scene summary line ("Cafe · 12 sounds · 0:30"). */
  SUMMARY_SEPARATOR: ' · ',
} as const;
