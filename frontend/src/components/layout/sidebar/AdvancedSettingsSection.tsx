"use client";

/** Advanced settings panel for LLM and audio models, API keys, colour theme, output device and sharing. */

import { useState, useEffect, useRef, useMemo, useCallback, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  Check,
  Brain,
  AudioLines,
  type LucideIcon,
} from "lucide-react";
import { RangeSlider } from "@/components/ui/RangeSlider";
import { ToggleField } from "@/components/ui/ToggleField";
import { getCssColorString } from "@/utils/utils";
import { CardSelect } from "@/components/ui/CardSelect";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { SearchBar } from "@/components/ui/SearchBar";
import { HoverTip } from "@/components/ui/HoverTip";
import { EmptyState } from "@/components/ui/EmptyState";
import { TtsLanguageInput } from "@/components/ui/TtsLanguageInput";
import { apiService } from "@/services/api";
import { chooseModel } from "@/lib/user-preferences-sync";
import type { TokenStatus, LLMProviders } from "@/services/api";
import type { ProjectStats } from "@/types/soundscape";
import { formatBytes } from "@/utils/formatBytes";
import { useTextGenerationStore } from "@/store/textGenerationStore";
import { isGuestActive } from "@/store/guestStore";
import { requireAccount } from "@/lib/auth/requireAccount";
import { useSoundscapeStore, useSceneWorkflowStore, useModelStore } from "@/store";
import { setElevenLabsApiKey, isElevenLabsKeySet } from "@/services/elevenlabs";
import { setServerKeySet } from "@/services/elevenlabsAvailability";
import { usePlan } from "@/hooks/usePlan";
import { useElevenLabsAvailable } from "@/hooks/useElevenLabsAvailable";
import { modelForPlan } from "@/lib/plan/planAccess";
import { PlanLockNote } from "@/components/ui/PlanLock";
import { StabilityNotice } from "@/components/ui/StabilityNotice";
import { useServiceVersions } from "@/hooks/useServiceVersions";
import { useAudioControlsStore } from "@/store/audioControlsStore";
import { useUIStore, type AdvancedSettingsFocusTarget } from "@/store/uiStore";
import { ShareSettingsSection } from "@/components/layout/sidebar/settings/ShareSettingsSection";
import { SimulationGeometrySettings } from "@/components/layout/sidebar/advanced/SimulationGeometrySettings";
import { OutputDeviceSelector } from "@/components/audio/OutputDeviceSelector";
import { AmbisonicSendControls } from "@/components/audio/AmbisonicSendControls";
import type { ColorThemePreference } from "@/utils/color-theme";
import {
  IR_CACHE,
  TTS_LANGUAGE,
  UI_BORDER_RADIUS,
  AUDIO_MODEL_TANGOFLUX,
  AUDIO_MODEL_SA3,
  ELEVENLABS_UNAVAILABLE,
  AUDIO_MODEL_ELEVENLABS,
  AUDIO_MODEL_NAMES,
  AUDIO_MODEL_DESCRIPTIONS,
  TTS_AVAILABLE_MODELS,
  TTS_MODEL_NAMES,
  LLM_MODEL_GEMINI_FLASH,
  LLM_MODEL_GEMINI_PRO,
  LLM_MODEL_NAMES,
  LLM_MODEL_TO_PROVIDER,
  DEFAULT_LISTENER_ORIENTATION,
  DEFAULT_SPEED_OF_SOUND,
  SPEED_OF_SOUND_MIN,
  SPEED_OF_SOUND_MAX,
  LISTENING_GAIN,
  DEFAULT_DIFFUSION_STEPS,
  SHARE_SETTINGS,
  COLOR_SCALES,
  COLOR_SCALE_IDS,
} from "@/utils/constants";
import type { ColorScaleId } from "@/types/colorScale";
import { useCanEdit } from "@/hooks/useCanEdit";

function isProviderInstalled(modelKey: string, llmProviders: LLMProviders | null): boolean {
  if (!llmProviders) return true;
  const key = LLM_MODEL_TO_PROVIDER[modelKey];
  if (!key) return true;
  return llmProviders[key as keyof LLMProviders]?.installed ?? true;
}

export interface AdvancedSettingsSectionProps {
  globalSteps: number;
  globalNegativePrompt: string;
  applyDenoising: boolean;
  trimSilence: boolean;
  applyNoiseReduction: boolean;
  audioModel: string;
  llmModel: string;
  onGlobalStepsChange: (value: number) => void;
  onGlobalNegativePromptChange: (value: string) => void;
  onApplyDenoisingChange: (value: boolean) => void;
  onTrimSilenceChange: (value: boolean) => void;
  onApplyNoiseReductionChange: (value: boolean) => void;
  onAudioModelChange: (value: string) => void;
  onLlmModelChange: (value: string) => void;
  onResetToDefaults: () => void;
  showAxesHelper: boolean;
  onShowAxesHelperChange: (value: boolean) => void;
  showLabelSprites: boolean;
  onShowLabelSpritesChange: (value: boolean) => void;
  showHoveringHighlight: boolean;
  onShowHoveringHighlightChange: (value: boolean) => void;
  showSoundSpheres: boolean;
  onShowSoundSpheresChange: (value: boolean) => void;
  showPlayingHighlight: boolean;
  onShowPlayingHighlightChange: (value: boolean) => void;
  showSceneListeners: boolean;
  onShowSceneListenersChange: (value: boolean) => void;
  showGroundGrid: boolean;
  onShowGroundGridChange: (value: boolean) => void;
  groundGridSpacing: number;
  onGroundGridSpacingChange: (value: number) => void;
  groundGridColor: string;
  onGroundGridColorChange: (value: string) => void;
  listenerOrientation: { x: number; y: number; z: number };
  onListenerOrientationChange: (orientation: { x: number; y: number; z: number }) => void;
  /** Delete the open project and go to Home. */
  onDeleteProject: () => Promise<void>;
}

// ── Section key type ──────────────────────────────────────────────────────────

type SectionKey = 'display' | 'acoustic' | 'tokens' | 'llm' | 'rendering' | 'share' | 'history';

const SECTION_LABELS: Record<SectionKey, string> = {
  display: 'Display',
  acoustic: 'Acoustics',
  tokens: 'API Tokens',
  llm: 'Models',
  rendering: 'Audio settings',
  share: SHARE_SETTINGS.SECTION_LABEL,
  history: 'History',
};

// 'tokens' is temporarily hidden from the nav (TokensSection code is kept for re-enabling).
const SECTION_KEYS: SectionKey[] = ['display', 'acoustic', 'llm', 'rendering', 'share', 'history'];

// OpenAI (ChatGPT) and Anthropic (Claude) are temporarily hidden from the LLM picker.
const LLM_MODEL_OPTIONS = [LLM_MODEL_GEMINI_FLASH, LLM_MODEL_GEMINI_PRO];

type SettingKey =
  | 'label-sprites' | 'hovering-highlight' | 'sound-spheres' | 'playing-highlight' | 'listeners' | 'ground-grid'
  | 'appearance' | 'interface-detail' | 'heatmap-colors'
  | 'grid-spacing' | 'grid-color' | 'grid-labels'
  | 'sound-speed' | 'simulation-geometry'
  | 'tokens'
  | 'llm-model' | 'tts-model' | 'tts-language' | 'audio-model'
  | 'diffusion-steps' | 'negative-prompt' | 'noise-reduction' | 'trim-silence'
  | 'listener-orientation' | 'spectrograms'
  | 'listening-gain' | 'output-device' | 'ambisonic-send' | 'ir-cache'
  | 'share-link'
  | 'auto-save' | 'delete-history';

interface SettingEntry {
  section: SectionKey;
  key: SettingKey;
  terms: string[];
}

const SETTINGS: SettingEntry[] = [
  { section: 'display', key: 'appearance', terms: ['appearance', 'theme', 'light', 'dark', 'color scheme', 'mode'] },
  { section: 'display', key: 'interface-detail', terms: ['interface', 'level of detail', 'detail', 'detailed', 'simple', 'expert', 'ui mode'] },
  { section: 'display', key: 'heatmap-colors', terms: ['heatmap colors', 'heatmap colours', 'color scale', 'colour scale', 'colormap', 'blue field', 'rainbow', 'diverging', 'heatmap', 'legend'] },
  { section: 'display', key: 'label-sprites', terms: ['label sprites', 'label', 'sprite'] },
  { section: 'display', key: 'hovering-highlight', terms: ['hovering highlight', 'hover', 'highlight'] },
  { section: 'display', key: 'sound-spheres', terms: ['sound spheres', 'sphere'] },
  { section: 'display', key: 'playing-highlight', terms: ['playing highlight', 'playing', 'realtime', 'highlight', 'audio reactive'] },
  { section: 'display', key: 'listeners', terms: ['listeners', 'listener'] },
  { section: 'display', key: 'ground-grid', terms: ['ground grid', 'grid'] },
  { section: 'display', key: 'grid-spacing', terms: ['grid spacing', 'spacing', 'grid'] },
  { section: 'display', key: 'grid-color', terms: ['grid color', 'color', 'grid'] },
  { section: 'display', key: 'grid-labels', terms: ['grid labels', 'grid numbers', 'axis labels', 'labels'] },

  { section: 'acoustic', key: 'sound-speed', terms: ['sound speed', 'speed', 'velocity'] },
  { section: 'acoustic', key: 'listener-orientation', terms: ['listener orientation', 'orientation', 'listener', 'x', 'y', 'z'] },
  { section: 'acoustic', key: 'simulation-geometry', terms: ['simulation geometry', 'weld', 'tolerance', 'coplanar', 'merge', 'two-sided', 'double-sided', 'orientation', 'preflight', 'geometry check'] },

  { section: 'tokens', key: 'tokens', terms: ['google', 'openai', 'anthropic', 'elevenlabs', 'token', 'api key', 'apply tokens'] },

  { section: 'llm', key: 'llm-model', terms: ['llm', 'llm model', 'models', 'language model', 'gemini'] },
  { section: 'llm', key: 'tts-model', terms: ['tts', 'tts model', 'speech', 'text to speech', 'gemini tts'] },
  { section: 'llm', key: 'tts-language', terms: ['tts language', 'language', 'voice', 'accent'] },
  { section: 'llm', key: 'audio-model', terms: ['text-to-audio', 'audio model', 'tangoflux', 'audioldm', 'elevenlabs', 'generator'] },
  { section: 'llm', key: 'diffusion-steps', terms: ['diffusion steps', 'steps', 'inference', 'text-to-audio settings'] },
  { section: 'llm', key: 'negative-prompt', terms: ['negative prompt', 'prompt', 'text-to-audio settings'] },
  { section: 'llm', key: 'noise-reduction', terms: ['noise reduction', 'denoising', 'noise', 'reduction', 'text-to-audio settings'] },
  { section: 'llm', key: 'trim-silence', terms: ['trim silence', 'silence', 'trim', 'text-to-audio settings'] },

  { section: 'rendering', key: 'output-device', terms: ['output device', 'audio device', 'sound device', 'audio card', 'sound card', 'speaker', 'output', 'sink', 'device'] },
  { section: 'rendering', key: 'ambisonic-send', terms: ['ambisonic send', 'ambisonics', 'ambix', 'multichannel', 'dante', 'holophonix', 'reaper', 'daw', 'b-format', 'stream', 'loudspeaker', 'dome'] },
  { section: 'rendering', key: 'spectrograms', terms: ['spectrograms', 'spectrogram'] },
  { section: 'rendering', key: 'ir-cache', terms: ['ir memory', 'impulse response', 'cache', 'memory', 'ram', 'performance'] },
  { section: 'rendering', key: 'listening-gain', terms: ['listening gain', 'gain', 'loudness', 'volume', 'level', 'spl', 'db', 'decibel', 'headroom'] },

  { section: 'share', key: 'share-link', terms: ['share', 'public link', 'embed', 'iframe', 'publish', 'read-only', 'link', 'viewer'] },

  { section: 'history', key: 'auto-save', terms: ['autosave', 'auto-save', 'soundscape', 'auto save', 'persist'] },
  { section: 'history', key: 'delete-history', terms: ['delete history', 'clear history', 'delete', 'history', 'reset project'] },
];

// ── Token input ───────────────────────────────────────────────────────────────

function TokenInput({
  label,
  value,
  onChange,
  isSet,
  placeholder,
  disabled = false,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  isSet: boolean;
  placeholder?: string;
  /** Read-only: the caller may not change this key (server keys, non-administrator). */
  disabled?: boolean;
}) {
  const [show, setShow] = useState(false);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    if (!v) setShow(false);
    onChange(v);
  };

  return (
    <div className="relative flex items-center">
      <input
        type={show ? "text" : "password"}
        value={value}
        onChange={handleChange}
        aria-label={label}
        disabled={disabled}
        placeholder={isSet ? "Already set — leave blank to keep" : (placeholder ?? "Paste token here")}
        className={`w-full px-2 py-1 text-xs rounded bg-secondary-lighter text-foreground border border-secondary-light focus:outline-none focus:border-primary transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${value ? "pr-7" : ""} ${isSet ? "placeholder:text-[9px] placeholder:text-blue-text" : "placeholder:text-secondary-hover"}`}
        style={{ borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
      />
        {value && (
          <HoverTip label={show ? "Hide" : "Show"}>
            <button
              type="button"
              onClick={() => setShow((s) => !s)}
              className="absolute right-1.5 text-secondary-hover hover:text-foreground transition-colors"
              aria-label={show ? "Hide" : "Show"}
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                width="12"
                height="12"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                {show ? (
                  <>
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" />
                    <path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" />
                    <line x1="1" y1="1" x2="23" y2="23" />
                  </>
                ) : (
                  <>
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </>
                )}
              </svg>
            </button>
          </HoverTip>
        )}
    </div>
  );
}

function searchMatches(query: string, terms: string[]): boolean {
  const q = query.toLowerCase().trim();
  if (!q) return false;
  const words = q.split(/\s+/);
  return terms.some((t) => words.some((w) => t.toLowerCase().includes(w)));
}

function TokenGroup({
  title,
  href,
  icon: LinkIcon,
  isSet,
  searchQuery = "",
  searchTerms = [],
  children,
}: {
  title: string;
  href: string;
  icon: LucideIcon;
  isSet: boolean;
  searchQuery?: string;
  searchTerms?: string[];
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const forceExpanded = searchMatches(searchQuery, [title, ...searchTerms]);
  const isOpen = forceExpanded || expanded;

  const headerColor = isSet ? "text-blue-text" : "text-secondary-hover";

  return (
    <div className="flex flex-col gap-1">
      <div className={`flex items-center gap-1 ${headerColor}`}>
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex items-center gap-1 min-w-0 flex-1 text-left hover:opacity-80 transition-opacity"
          aria-expanded={isOpen}
        >
          {isOpen
            ? <ChevronDown size={11} className="shrink-0" />
            : <ChevronRight size={11} className="shrink-0" />}
          <span className="text-[9px] uppercase tracking-wider">{title}</span>
        </button>
        <HoverTip label={href}>
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="shrink-0 hover:opacity-70 transition-opacity"
            aria-label={`Open ${title} key page`}
          >
            <LinkIcon size={12} strokeWidth={2} />
          </a>
        </HoverTip>
        {isSet && (
          <Check size={12} strokeWidth={2.5} className="shrink-0 text-blue-text" aria-label="Token set" />
        )}
      </div>
      {isOpen && (
        <div className="flex flex-col gap-1.5">
          {children}
        </div>
      )}
    </div>
  );
}

function CollapsibleGroup({
  title,
  forceExpanded = false,
  highlight = false,
  expandSignal = 0,
  children,
}: {
  title: string;
  forceExpanded?: boolean;
  highlight?: boolean;
  /** Bumping this to a positive value opens the group (stays open after). */
  expandSignal?: number;
  children: ReactNode;
}) {
  const [expanded, setExpanded] = useState(false);
  const isOpen = forceExpanded || expanded;

  useEffect(() => {
    if (expandSignal > 0) setExpanded(true);
  }, [expandSignal]);

  return (
    <div
      className="flex flex-col gap-1"
      style={highlight ? { boxShadow: '0 0 0 1.5px var(--color-primary)', borderRadius: '6px' } : undefined}
    >
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center gap-1 w-full text-left text-[9px] uppercase tracking-wider text-secondary-hover hover:opacity-80 transition-opacity"
        aria-expanded={isOpen}
      >
        {isOpen
          ? <ChevronDown size={11} className="shrink-0" />
          : <ChevronRight size={11} className="shrink-0" />}
        <span>{title}</span>
      </button>
      {isOpen && (
        <div className="flex flex-col gap-1.5">
          {children}
        </div>
      )}
    </div>
  );
}

// ── Tokens section ────────────────────────────────────────────────────────────

function TokensSection({ searchQuery = "" }: { searchQuery?: string }) {
  const [status, setStatus] = useState<TokenStatus | null>(null);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState<string | null>(null);

  const [googleKey, setGoogleKey] = useState("");
  const [openaiKey, setOpenaiKey] = useState("");
  const [anthropicKey, setAnthropicKey] = useState("");
  const [elevenlabsKey, setElevenlabsKey] = useState("");
  const [elevenlabsSet, setElevenlabsSet] = useState(() => isElevenLabsKeySet());
  const [elevenlabsServerKey, setElevenlabsServerKey] = useState("");

  const savedRef = useRef({ google: "", openai: "", anthropic: "", elevenlabs: "", elevenlabsServer: "" });
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    // A signed-out visitor has no keys on the server to read.
    if (isGuestActive()) {
      setLoaded(true);
      return;
    }
    apiService.getTokenStatus().then(setStatus).catch(() => {}).finally(() => setLoaded(true));
  }, []);

  const handleSave = async () => {
    if (!requireAccount()) return;
    setSaving(true);
    setSaveMsg(null);
    try {
      const update: Record<string, string> = {};
      if (googleKey) update.google_api_key = googleKey;
      if (openaiKey) update.openai_api_key = openaiKey;
      if (anthropicKey) update.anthropic_api_key = anthropicKey;
      if (elevenlabsServerKey) update.elevenlabs_api_key = elevenlabsServerKey;

      if (status?.can_edit && Object.keys(update).length > 0) {
        const next = await apiService.updateTokens(update);
        setStatus(next);
        setServerKeySet(next.elevenlabs_api_key_set ?? false);
      }

      if (elevenlabsKey) {
        setElevenLabsApiKey(elevenlabsKey);
        setElevenlabsSet(true);
      }

      savedRef.current = {
        google: googleKey,
        openai: openaiKey,
        anthropic: anthropicKey,
        elevenlabs: elevenlabsKey,
        elevenlabsServer: elevenlabsServerKey,
      };
      setSaveMsg("Saved");
      setTimeout(() => {
        if (window.confirm("Reload the page to apply the new tokens? (unsaved data will be lost)")) {
          window.location.reload();
        }
      }, 800);
    } catch {
      setSaveMsg("Error saving");
    } finally {
      setSaving(false);
      setTimeout(() => setSaveMsg(null), 3000);
    }
  };

  const { google: gv, openai: ov, anthropic: av, elevenlabs: ev, elevenlabsServer: esv } = savedRef.current;
  const hasChanges =
    googleKey !== gv || openaiKey !== ov || anthropicKey !== av || elevenlabsKey !== ev || elevenlabsServerKey !== esv;

  if (!loaded) {
    return <p className="text-[10px] text-secondary-hover">Loading tokens…</p>;
  }

  const googleSet = status?.google_api_key_set ?? false;
  const openaiSet = status?.openai_api_key_set ?? false;
  const anthropicSet = status?.anthropic_api_key_set ?? false;
  const elevenlabsServerSet = status?.elevenlabs_api_key_set ?? false;
  // The server keys serve every user: only an administrator may change them (the ElevenLabs key is this browser's).
  const canEditServerKeys = status?.can_edit ?? false;

  return (
    <div className="flex flex-col gap-2">
      {!canEditServerKeys && (
        <p className="text-[10px] text-secondary-hover">Only an administrator can change the server&apos;s API keys.</p>
      )}
      <TokenGroup title="Google AI" href="https://aistudio.google.com/app/apikey" icon={Brain} isSet={googleSet} searchQuery={searchQuery} searchTerms={["google", "token", "api key"]}>
        <TokenInput label="GOOGLE_API_KEY" value={googleKey} onChange={setGoogleKey} isSet={googleSet} disabled={!canEditServerKeys} />
      </TokenGroup>

      <TokenGroup title="OpenAI" href="https://platform.openai.com/api-keys" icon={Brain} isSet={openaiSet} searchQuery={searchQuery} searchTerms={["openai", "token", "api key"]}>
        <TokenInput label="OPENAI_API_KEY" value={openaiKey} onChange={setOpenaiKey} isSet={openaiSet} disabled={!canEditServerKeys} />
      </TokenGroup>

      <TokenGroup title="Anthropic" href="https://console.anthropic.com/settings/keys" icon={Brain} isSet={anthropicSet} searchQuery={searchQuery} searchTerms={["anthropic", "token", "api key"]}>
        <TokenInput label="ANTHROPIC_API_KEY" value={anthropicKey} onChange={setAnthropicKey} isSet={anthropicSet} disabled={!canEditServerKeys} />
      </TokenGroup>

      <TokenGroup title="ElevenLabs" href="https://elevenlabs.io/app/settings/api-keys" icon={AudioLines} isSet={elevenlabsSet || elevenlabsServerSet} searchQuery={searchQuery} searchTerms={["elevenlabs", "token", "api key"]}>
        {/* Your key stays in this browser; the server's key serves the members who typed none. */}
        <TokenInput label="ELEVENLABS_API_KEY (this browser)" value={elevenlabsKey} onChange={setElevenlabsKey} isSet={elevenlabsSet} />
        {canEditServerKeys && (
          <TokenInput label="ELEVENLABS_API_KEY (server)" value={elevenlabsServerKey} onChange={setElevenlabsServerKey} isSet={elevenlabsServerSet} />
        )}
      </TokenGroup>

      <div className="flex items-center gap-2 mt-1">
        <button
          onClick={handleSave}
          disabled={saving || !hasChanges}
          className="flex-1 py-1.5 text-xs font-medium rounded transition-colors disabled:opacity-40"
          style={{ background: 'var(--color-primary)', color: "white", borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
        >
          {saving ? "Saving…" : "Apply Tokens"}
        </button>
        {saveMsg && (
          <span className="text-[10px]" style={{ color: saveMsg === "Saved" ? 'var(--color-success)' : 'var(--color-error)' }}>
            {saveMsg}
          </span>
        )}
      </div>
    </div>
  );
}

// ── Main component ────────────────────────────────────────────────────────────

export function AdvancedSettingsSection({
  globalSteps,
  globalNegativePrompt,
  trimSilence,
  applyNoiseReduction,
  audioModel,
  llmModel,
  onGlobalStepsChange,
  onGlobalNegativePromptChange,
  onTrimSilenceChange,
  onApplyNoiseReductionChange,
  onAudioModelChange,
  onLlmModelChange,
  onResetToDefaults,
  showLabelSprites,
  onShowLabelSpritesChange,
  showHoveringHighlight,
  onShowHoveringHighlightChange,
  showSoundSpheres,
  onShowSoundSpheresChange,
  showPlayingHighlight,
  onShowPlayingHighlightChange,
  showSceneListeners,
  onShowSceneListenersChange,
  showGroundGrid,
  onShowGroundGridChange,
  groundGridSpacing,
  onGroundGridSpacingChange,
  groundGridColor,
  onGroundGridColorChange,
  listenerOrientation,
  onListenerOrientationChange,
  onDeleteProject,
}: AdvancedSettingsSectionProps) {
  const [activeSection, setActiveSection] = useState<SectionKey>(SECTION_KEYS[0]);
  const [searchQuery, setSearchQuery] = useState('');
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [projectStats, setProjectStats] = useState<ProjectStats | null>(null);
  const [statsLoading, setStatsLoading] = useState(false);
  const [highlightTarget, setHighlightTarget] = useState<AdvancedSettingsFocusTarget | null>(null);
  const ttsLanguageRef = useRef<HTMLInputElement>(null);

  const isSearchActive = searchQuery.trim().length > 0;

  const { matchingSections, visibleKeys } = useMemo(() => {
    if (!isSearchActive) {
      return { matchingSections: SECTION_KEYS, visibleKeys: new Set<SettingKey>() };
    }
    const q = searchQuery.toLowerCase().trim();
    const words = q.split(/\s+/);
    const sections = new Set<SectionKey>();
    const keys = new Set<SettingKey>();

    for (const entry of SETTINGS) {
      if (!SECTION_KEYS.includes(entry.section)) continue;
      const label = SECTION_LABELS[entry.section].toLowerCase();
      const entryMatches =
        words.some((w) => label.includes(w)) ||
        entry.terms.some((t) => words.some((w) => t.toLowerCase().includes(w)));

      if (entryMatches) {
        sections.add(entry.section);
        keys.add(entry.key);
      }
    }

    return {
      matchingSections: Array.from(sections),
      visibleKeys: keys,
    };
  }, [searchQuery, isSearchActive]);

  useEffect(() => {
    if (isSearchActive && matchingSections.length > 0 && !matchingSections.includes(activeSection)) {
      setActiveSection(matchingSections[0]);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [matchingSections, isSearchActive]);

  const isVisible = useCallback(
    (...keys: SettingKey[]) => {
      if (!isSearchActive) return true;
      return keys.some((k) => visibleKeys.has(k));
    },
    [isSearchActive, visibleKeys],
  );

  const serviceVersions = useServiceVersions();
  const llmProviders = serviceVersions?.llm_providers ?? null;

  const tokenSettingsTrigger = useTextGenerationStore((s) => s.tokenSettingsTrigger);
  useEffect(() => {
    if (tokenSettingsTrigger > 0 && SECTION_KEYS.includes('tokens')) setActiveSection('tokens');
  }, [tokenSettingsTrigger]);

  // Shortcut requests from cards (e.g. the TTS Language row / "Even more settings").
  const advancedSettingsFocus = useUIStore((s) => s.advancedSettingsFocus);
  useEffect(() => {
    if (!advancedSettingsFocus) return;
    setSearchQuery('');
    setActiveSection('llm');
    setHighlightTarget(advancedSettingsFocus.target);
    const t = setTimeout(() => setHighlightTarget(null), 2500);
    return () => clearTimeout(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [advancedSettingsFocus?.seq]);

  // Move focus into the TTS Language field once its section is rendered.
  useEffect(() => {
    if (activeSection !== 'llm' || highlightTarget !== 'tts-language') return;
    ttsLanguageRef.current?.focus();
  }, [activeSection, highlightTarget]);

  // Scene listening gain: saved with the scene, so an edit (hidden in the share view).
  const canEditScene = useCanEdit();
  const listeningGainDb = useAudioControlsStore((s) => s.listeningGainDb);
  const setListeningGainDb = useAudioControlsStore((s) => s.setListeningGainDb);

  const ttsLanguage = useAudioControlsStore((s) => s.ttsLanguage);
  const setTtsLanguage = useAudioControlsStore((s) => s.setTtsLanguage);
  // A free account uses the default models: the pickers show them, locked.
  const planAccess = usePlan();
  const modelsLocked = !planAccess.canUseMemberTools;
  const elevenLabsAvailable = useElevenLabsAvailable();
  const ttsModel = modelForPlan(planAccess, 'ttsModel', useSoundscapeStore((s) => s.ttsModel));
  const shownLlmModel = modelForPlan(planAccess, 'llmModel', llmModel);
  const shownAudioModel = modelForPlan(planAccess, 'audioModel', audioModel);
  // A model picked here is the user's choice: it is persisted, while untouched
  // models keep following the constants.ts defaults (lib/user-preferences-sync).
  const handleTtsModelChange = (v: string) => chooseModel('ttsModel', v);
  const handleLlmModelChange = (v: string) => { chooseModel('llmModel', v); onLlmModelChange(v); };
  const handleAudioModelChange = (v: string) => { chooseModel('audioModel', v); onAudioModelChange(v); };

  const globalSoundSpeed = useUIStore((s) => s.globalSoundSpeed);
  const setGlobalSoundSpeed = useUIStore((s) => s.setGlobalSoundSpeed);
  const showSpectrograms = useUIStore((s) => s.showSpectrograms);
  const setShowSpectrograms = useUIStore((s) => s.setShowSpectrograms);
  const enableAutoSave = useUIStore((s) => s.enableAutoSave);
  // Home has nowhere to save to: there, "Save" makes a project first.
  const openProject = useModelStore((s) => s.project);
  const openProjectId = openProject?.project_id ?? null;
  const setEnableAutoSave = useUIStore((s) => s.setEnableAutoSave);
  const colorTheme = useUIStore((s) => s.colorTheme);
  const irCacheBudgetMB = useUIStore((s) => s.irCacheBudgetMB);
  const setIRCacheBudgetMB = useUIStore((s) => s.setIRCacheBudgetMB);
  const setColorTheme = useUIStore((s) => s.setColorTheme);
  const heatmapColorScale = useUIStore((s) => s.heatmapColorScale);
  const setHeatmapColorScale = useUIStore((s) => s.setHeatmapColorScale);
  const uiMode = useUIStore((s) => s.uiMode);
  const switchUIMode = useSceneWorkflowStore((s) => s.switchUIMode);
  const showGroundGridLabels = useUIStore((s) => s.showGroundGridLabels);
  const setShowGroundGridLabels = useUIStore((s) => s.setShowGroundGridLabels);
  const resolvedGridColor = groundGridColor || getCssColorString('--color-primary');
  const gridColorPickerValue = /^#[0-9a-fA-F]{6}$/.test(resolvedGridColor)
    ? resolvedGridColor
    : null;

  useEffect(() => {
    if (activeSection !== 'history' || !openProjectId) return;
    let isCurrent = true;
    setStatsLoading(true);
    apiService
      .getProjectStats(openProjectId)
      .then((stats) => { if (isCurrent) setProjectStats(stats); })
      .catch(() => {}) // the section then says that nothing is saved
      .finally(() => { if (isCurrent) setStatsLoading(false); });
    return () => { isCurrent = false; };
  }, [activeSection, openProjectId]);

  return (
    <div className="flex flex-col gap-1.5 w-full">
      <div className="flex items-center justify-between mb-0.5 gap-2">
        <SearchBar
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search settings..."
          className="flex-1 min-w-0"
        />
        <HoverTip label="Reset to defaults">
          <button
            onClick={onResetToDefaults}
            className="text-[10px] transition-opacity hover:opacity-60 text-secondary-hover shrink-0"
          >
            Reset
          </button>
        </HoverTip>
      </div>

      {/* Two-column layout: left nav + right content */}
      <div className="flex gap-2 w-full min-h-0">

        {/* Left: vertical menu */}
        <nav className="flex flex-col gap-0.5 shrink-0">
          {SECTION_KEYS.filter((k) => matchingSections.includes(k)).map((key) => {
            const isActive = activeSection === key;
            return (
              <button
                key={key}
                onClick={() => { if (!isActive) setActiveSection(key); }}
                className="text-left px-1 py-0.5 text-[10px] transition-colors rounded-sm whitespace-nowrap"
                style={{
                  color: isActive ? 'var(--color-primary)' : 'var(--color-secondary-hover)',
                  fontWeight: isActive ? 700 : 400,
                }}
              >
                {SECTION_LABELS[key]}
              </button>
            );
          })}
        </nav>

        {/* Divider */}
        <div className="w-px bg-secondary-light shrink-0 self-stretch" />

        {/* Right: content */}
        <div className="flex-1 min-w-0">
          {activeSection === 'display' && (
            <div className="flex flex-col gap-1">
              {isVisible('appearance') && (
                <div className="flex flex-col gap-2 py-0.5">
                  <span className="text-[10px] whitespace-nowrap tracking-wider text-secondary-hover">View mode</span>
                  <CardSelect
                    compact
                    value={colorTheme}
                    onChange={(v) => setColorTheme(v as ColorThemePreference)}
                    options={[
                      { value: 'system', label: 'System' },
                      { value: 'light', label: 'Light' },
                      { value: 'dark', label: 'Dark' },
                    ]}
                  />
                </div>
              )}
              {isVisible('interface-detail') && (
                <div className="flex flex-col gap-2 py-0.5">
                  <span className="text-[10px] whitespace-nowrap tracking-wider text-secondary-hover">Interface level of detail</span>
                  <CardSelect
                    compact
                    value={uiMode}
                    onChange={(v) => { if (v !== uiMode) switchUIMode(v as typeof uiMode); }}
                    options={[
                      { value: 'simple', label: 'Simple' },
                      { value: 'expert', label: 'Detailed' },
                    ]}
                  />
                </div>
              )}
              {isVisible('heatmap-colors') && (
                <div className="flex flex-col gap-2 py-0.5">
                  <span className="text-[10px] whitespace-nowrap tracking-wider text-secondary-hover">Heatmap colour scale</span>
                  <CardSelect
                    compact
                    value={heatmapColorScale}
                    onChange={(v) => setHeatmapColorScale(v as ColorScaleId)}
                    options={COLOR_SCALE_IDS.map((id) => ({ value: id, label: COLOR_SCALES[id].label }))}
                  />
                </div>
              )}
              {/* <ToggleField checked={showAxesHelper} onChange={onShowAxesHelperChange} label="Show axes helper" /> */}
              {isVisible('label-sprites') && (
                <ToggleField checked={showLabelSprites} onChange={onShowLabelSpritesChange} label="Show label sprites" />
              )}
              {isVisible('hovering-highlight') && (
                <ToggleField checked={showHoveringHighlight} onChange={onShowHoveringHighlightChange} label="Hovering highlight" />
              )}
              {isVisible('sound-spheres') && (
                <ToggleField checked={showSoundSpheres} onChange={onShowSoundSpheresChange} label="Show sound spheres" />
              )}
              {isVisible('playing-highlight') && (
                <ToggleField checked={showPlayingHighlight} onChange={onShowPlayingHighlightChange} label="Highlight playing sounds" />
              )}
              {isVisible('listeners') && (
                <ToggleField checked={showSceneListeners} onChange={onShowSceneListenersChange} label="Show listeners" />
              )}
              {isVisible('ground-grid') && (
                <ToggleField checked={showGroundGrid} onChange={onShowGroundGridChange} label="Show ground grid" />
              )}
              {showGroundGrid && isVisible('grid-spacing', 'grid-color', 'grid-labels') && (
                <div className="flex flex-col gap-1 pl-2 border-l border-secondary-light">
                  {isVisible('grid-labels') && (
                    <ToggleField
                      checked={showGroundGridLabels}
                      onChange={setShowGroundGridLabels}
                      label="Show labels"
                    />
                  )}
                  {isVisible('grid-spacing') && (
                    <RangeSlider
                      label="Spacing"
                      value={groundGridSpacing}
                      min={0.5}
                      max={50}
                      step={0.5}
                      unit="m"
                      onChange={onGroundGridSpacingChange}
                      defaultValue={5}
                      hoverText="Distance between grid lines in metres. Double-click to reset to 5 m."
                    />
                  )}
                  {isVisible('grid-color') && gridColorPickerValue && (
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-[10px] text-foreground">Color</label>
                      <HoverTip label="Grid line color">
                        <input
                          type="color"
                          value={gridColorPickerValue}
                          onChange={(e) => onGroundGridColorChange(e.target.value)}
                          className="w-8 h-5 cursor-pointer rounded border border-secondary-light bg-transparent"
                          aria-label="Grid line color"
                        />
                      </HoverTip>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeSection === 'acoustic' && (
            <div className="flex flex-col gap-2">
              {isVisible('sound-speed') && (
                <RangeSlider
                  label="Sound speed"
                  value={globalSoundSpeed}
                  min={SPEED_OF_SOUND_MIN}
                  max={SPEED_OF_SOUND_MAX}
                  step={1}
                  unit="m/s"
                  onChange={setGlobalSoundSpeed}
                  defaultValue={DEFAULT_SPEED_OF_SOUND}
                  hoverText="Applied to all                   simulation engines (pyroomacoustics, Resonance Audio). Double-click to reset to 343 m/s."
                />
              )}              {isVisible('listener-orientation') && (
                <CollapsibleGroup title="Listener orientation" forceExpanded={isSearchActive}>
                  {(['x', 'y', 'z'] as const).map((axis) => (
                    <RangeSlider
                      key={axis}
                      label={axis.toUpperCase()}
                      value={listenerOrientation[axis]}
                      min={-1}
                      max={1}
                      step={0.1}
                      defaultValue={DEFAULT_LISTENER_ORIENTATION[axis]}
                      onChange={(v) => onListenerOrientationChange({ ...listenerOrientation, [axis]: v })}
                    />
                  ))}
                </CollapsibleGroup>
              )}
              {isVisible('simulation-geometry') && (
                <CollapsibleGroup title="Simulation geometry" forceExpanded={isSearchActive}>
                  <SimulationGeometrySettings />
                </CollapsibleGroup>
              )}
            </div>
          )}

          {activeSection === 'tokens' && (
            isVisible('tokens') && <TokensSection searchQuery={searchQuery} />
          )}

          {activeSection === 'llm' && (
            <div className="flex flex-col gap-2">
              {isVisible('llm-model') && (
                <div className="flex flex-col gap-0.5">
                  <label className="text-[10px] text-secondary-hover">LLM model</label>
                  <CardSelect
                    value={shownLlmModel}
                    disabled={modelsLocked}
                    onChange={handleLlmModelChange}
                    options={LLM_MODEL_OPTIONS.map((m) => {
                      const installed = isProviderInstalled(m, llmProviders);
                      return {
                        value: m,
                        label: `${LLM_MODEL_NAMES[m]}${!installed ? " (not installed)" : ""}`,
                        disabled: !installed,
                      };
                    })}
                  />
                </div>
              )}
              {isVisible('tts-model') && (
                <div className="flex flex-col gap-0.5">
                  <label className="text-[10px] text-secondary-hover">TTS Model</label>
                  <CardSelect
                    forceMenu
                    value={ttsModel}
                    disabled={modelsLocked}
                    onChange={handleTtsModelChange}
                    options={TTS_AVAILABLE_MODELS.map((m) => ({
                      value: m,
                      label: TTS_MODEL_NAMES[m],
                    }))}
                  />
                </div>
              )}
              {isVisible('tts-language') && (
                <div className="flex flex-col gap-0.5">
                  <label className="text-[10px] text-secondary-hover">TTS Language</label>
                  <TtsLanguageInput
                    inputRef={ttsLanguageRef}
                    value={ttsLanguage}
                    onChange={setTtsLanguage}
                    placeholder={TTS_LANGUAGE.PLACEHOLDER}
                    style={
                      highlightTarget === 'tts-language'
                        ? { boxShadow: '0 0 0 1.5px var(--color-primary)' }
                        : undefined
                    }
                  />
                </div>
              )}
              {isVisible('audio-model') && (
                <div className="flex flex-col gap-0.5">
                  <label className="text-[10px] text-secondary-hover">Text-to-audio Model</label>
                  <CardSelect
                    forceMenu
                    value={shownAudioModel}
                    disabled={modelsLocked}
                    onChange={handleAudioModelChange}
                    options={[
                      {
                        value: AUDIO_MODEL_TANGOFLUX,
                        label: AUDIO_MODEL_NAMES[AUDIO_MODEL_TANGOFLUX],
                        title: AUDIO_MODEL_DESCRIPTIONS[AUDIO_MODEL_TANGOFLUX],
                      },
                      {
                        value: AUDIO_MODEL_SA3,
                        label: AUDIO_MODEL_NAMES[AUDIO_MODEL_SA3],
                        title: AUDIO_MODEL_DESCRIPTIONS[AUDIO_MODEL_SA3],
                      },
                      {
                        value: AUDIO_MODEL_ELEVENLABS,
                        label: AUDIO_MODEL_NAMES[AUDIO_MODEL_ELEVENLABS],
                        // Offered with a key typed here or the server's; otherwise it says how to get one.
                        title: elevenLabsAvailable ? AUDIO_MODEL_DESCRIPTIONS[AUDIO_MODEL_ELEVENLABS] : ELEVENLABS_UNAVAILABLE,
                        disabled: !elevenLabsAvailable,
                      },
                    ]}
                  />
                  {modelsLocked && <PlanLockNote feature="models" />}
                  {shownAudioModel === AUDIO_MODEL_SA3 && <StabilityNotice />}
                </div>
              )}
              {isVisible('diffusion-steps', 'negative-prompt', 'noise-reduction', 'trim-silence') && (
                <CollapsibleGroup
                  title="Text-to-audio settings"
                  forceExpanded={isSearchActive || highlightTarget === 'text-to-audio'}
                  highlight={highlightTarget === 'text-to-audio'}
                  expandSignal={highlightTarget === 'text-to-audio' ? (advancedSettingsFocus?.seq ?? 0) : 0}
                >
                  {audioModel !== AUDIO_MODEL_ELEVENLABS && isVisible('diffusion-steps') && (
                    <RangeSlider
                      label="Diffusion Steps"
                      value={globalSteps}
                      min={10}
                      max={100}
                      step={5}
                      defaultValue={DEFAULT_DIFFUSION_STEPS}
                      onChange={onGlobalStepsChange}
                      hoverText="Higher steps = better quality but slower"
                    />
                  )}
                  {audioModel !== AUDIO_MODEL_ELEVENLABS && isVisible('negative-prompt') && (
                    <div>
                      <label className="block text-[10px] mb-1 text-foreground">Negative Prompt</label>
                      <textarea
                        value={globalNegativePrompt}
                        onChange={(e) => onGlobalNegativePromptChange(e.target.value)}
                        placeholder="e.g., distorted, reverb, echo"
                        className="w-full px-2 py-1.5 text-xs rounded bg-secondary-lighter text-foreground border border-secondary-light resize-none placeholder:text-secondary-hover focus:border-primary focus:outline-none transition-colors"
                        style={{ borderRadius: `${UI_BORDER_RADIUS.SM}px` }}
                        rows={2}
                      />
                    </div>
                  )}
                  {isVisible('noise-reduction') && (
                    <ToggleField
                      checked={applyNoiseReduction}
                      onChange={onApplyNoiseReductionChange}
                      label="Apply noise reduction"
                      disabled={audioModel === AUDIO_MODEL_ELEVENLABS}
                    />
                  )}
                  {applyNoiseReduction && isVisible('trim-silence') && (
                    <ToggleField
                      checked={trimSilence}
                      onChange={onTrimSilenceChange}
                      label="Trim silence"
                    />
                  )}
                </CollapsibleGroup>
              )}
            </div>
          )}

          {activeSection === 'rendering' && (
            <div className="flex flex-col gap-2">
              {isVisible('output-device') && (
                <OutputDeviceSelector />
              )}
              {isVisible('ambisonic-send') && (
                <CollapsibleGroup title="Ambisonic send (AmbiX)" forceExpanded={isSearchActive}>
                  <AmbisonicSendControls />
                </CollapsibleGroup>
              )}
              {isVisible('ir-cache') && (
                <HoverTip label={IR_CACHE.SETTING_HINT}>
                  <div className="flex flex-col gap-2 py-0.5">
                    <span className="text-[10px] whitespace-nowrap tracking-wider text-secondary-hover">{IR_CACHE.SETTING_LABEL}</span>
                    <CardSelect
                      compact
                      value={irCacheBudgetMB === null ? 'auto' : String(irCacheBudgetMB)}
                      onChange={(v) => setIRCacheBudgetMB(v === 'auto' ? null : Number(v))}
                      options={IR_CACHE.SETTING_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
                    />
                  </div>
                </HoverTip>
              )}
              {isVisible('listening-gain') && canEditScene && (
                <RangeSlider
                  label="Listening gain"
                  value={listeningGainDb}
                  min={LISTENING_GAIN.MIN}
                  max={LISTENING_GAIN.MAX}
                  step={1}
                  unit="dB"
                  onChange={setListeningGainDb}
                  defaultValue={LISTENING_GAIN.NEW_SCENE_DB}
                  hoverText={`Gain of the whole scene before the output limiter, saved with the scene. Sound levels are dB(A) at 1 m, so this sets how loud the calibrated scene plays. Double-click to reset to ${LISTENING_GAIN.NEW_SCENE_DB} dB.`}
                />
              )}
              {isVisible('spectrograms') && (
                <ToggleField
                  checked={showSpectrograms}
                  onChange={setShowSpectrograms}
                  label="Show spectrograms"
                />
              )}
            </div>
          )}

          {activeSection === 'share' && (
            <ShareSettingsSection />
          )}

          {activeSection === 'history' && (
            <div className="flex flex-col gap-2">
              {isVisible('auto-save') && (
                <ToggleField
                  checked={enableAutoSave && !!openProject}
                  onChange={setEnableAutoSave}
                  disabled={!openProject}
                  label={openProject ? 'Autosave' : 'Autosave (save as a project first)'}
                />
              )}
              {isVisible('delete-history') && (
                <div className="flex flex-col gap-1.5">
                  {projectStats?.found ? (
                    <div
                      className="flex flex-col gap-1 p-1.5 rounded text-[10px] leading-tight"
                      style={{
                        background: 'var(--color-secondary-lighter)',
                        borderRadius: `${UI_BORDER_RADIUS.SM}px`,
                      }}
                    >
                      {openProject && (
                        <div className="font-medium text-foreground">
                          {openProject.name}
                        </div>
                      )}
                      {projectStats.created_at && (
                        <div className="text-secondary-hover">
                          Saved {new Date(projectStats.created_at).toLocaleDateString()}
                          {projectStats.last_modified && projectStats.last_modified !== projectStats.created_at
                            ? ` \u00b7 Updated ${new Date(projectStats.last_modified).toLocaleDateString()}`
                            : ''}
                        </div>
                      )}
                      <div className="flex flex-wrap gap-x-2 gap-y-0.5 mt-0.5">
                        {projectStats.sound_configs > 0 && (
                          <span className="text-secondary-hover">
                            {projectStats.sound_configs} config{projectStats.sound_configs !== 1 ? 's' : ''}
                          </span>
                        )}
                        {projectStats.sound_events > 0 && (
                          <span className="text-secondary-hover">
                            {projectStats.sound_events} sound{projectStats.sound_events !== 1 ? 's' : ''}
                          </span>
                        )}
                        {projectStats.audio_files > 0 && (
                          <span className="text-secondary-hover">
                            {projectStats.audio_files} audio file{projectStats.audio_files !== 1 ? 's' : ''} ({formatBytes(projectStats.audio_size_bytes)})
                          </span>
                        )}
                        {projectStats.ir_files > 0 && (
                          <span className="text-secondary-hover">
                            {projectStats.ir_files} IR{projectStats.ir_files !== 1 ? 's' : ''} ({formatBytes(projectStats.ir_size_bytes)})
                          </span>
                        )}
                        {projectStats.receivers > 0 && (
                          <span className="text-secondary-hover">
                            {projectStats.receivers} receiver{projectStats.receivers !== 1 ? 's' : ''}
                          </span>
                        )}
                        {projectStats.simulation_configs > 0 && (
                          <span className="text-secondary-hover">
                            {projectStats.simulation_configs} simulation{projectStats.simulation_configs !== 1 ? 's' : ''}
                          </span>
                        )}
                        {projectStats.analysis_cards > 0 && (
                          <span className="text-secondary-hover">
                            {projectStats.analysis_cards} analysis card{projectStats.analysis_cards !== 1 ? 's' : ''}
                          </span>
                        )}
                      </div>
                      {projectStats.total_size_bytes > 0 && (
                        <div className="text-secondary-hover">
                          Total: {formatBytes(projectStats.total_size_bytes)}
                        </div>
                      )}
                    </div>
                  ) : statsLoading ? (
                    <p className="text-[10px] text-secondary-hover">Loading saved data info...</p>
                  ) : (
                    <EmptyState message="Nothing saved yet." />
                  )}
                  {openProject && (showDeleteConfirm ? (
                    <ConfirmDialog
                      message={`Delete “${openProject.name}” with its model, sounds and simulations? This cannot be undone.`}
                      confirmLabel="Delete"
                      variant="danger"
                      disabled={deleting}
                      onConfirm={() => {
                        setDeleting(true);
                        void onDeleteProject().finally(() => setDeleting(false));
                      }}
                      onCancel={() => setShowDeleteConfirm(false)}
                    />
                  ) : (
                      <button
                        onClick={() => setShowDeleteConfirm(true)}
                        className="py-1.5 text-xs font-medium rounded transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                        style={{
                          background: 'color-mix(in srgb, var(--color-error) 15%, transparent)',
                          color: 'var(--color-error)',
                          border: '1px solid var(--color-error)',
                          borderRadius: `${UI_BORDER_RADIUS.SM}px`,
                        }}
                      >
                        Delete project
                      </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
