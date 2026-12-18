'use client';

/** Collapsible settings section of a generated card, showing a read-only summary or the editable settings with a footer. */

import type { HybridSimulationConfig } from '@/types/acoustics';
import { engineSummaryRows, outputChoice } from '@/lib/acoustics/geometric-engine';
import { IMAGE_PREVIEW, likelinessToSurprise, PYROOMACOUSTICS_SIMULATION_MODE_NAMES, SCENARIO_SURPRISE, SIMPLE_MODE } from '@/utils/constants';
import { useState, type ReactNode } from 'react';
import { ChevronDown, ChevronRight, RotateCcw } from 'lucide-react';
import type { CardBaseConfig, CardType } from '@/types/card';
import type { PyroomAcousticsSimulationConfig, PffdtdSimulationConfig } from '@/types/acoustics';
import type {
  TextAnalysisConfig,
  AnalyzeModelConfig,
  ScenarioConfig,
} from '@/types/analysis';
import type { SoundGenerationConfig } from '@/types';
import { useAudioControlsStore } from '@/store';
import { HoverTip } from '@/components/ui/HoverTip';
import { ModifiedFieldsProvider } from '@/components/ui/ModifiedMark';
import { formatScenarioPeople } from '@/utils/scenarioSpeech';
import { ImagePreviewButton } from '@/components/ui/ImagePreviewButton';
import { formatGridSpacing } from '@/lib/acoustics/pffdtd-grid';

/**
 * SettingsSummary Component
 *
 * A collapsible settings section rendered on generated cards (via Card). It
 * shows either:
 * - `children` — the card's editable settings UI (same editors as the pending
 *   state) directly on the card (no box of their own: card, then control),
 *   with an optional `footer` (Revert / Regenerate). Labels of fields listed in
 *   `modifiedFields` show a "*" (see ModifiedMark). Kept mounted while
 *   collapsed so editors with live side effects (e.g. material assignment)
 *   don't remount.
 * - `rows` — a read-only label/value recap, for cards where regenerating makes
 *   no sense (uploads, imported IRs…). Renders nothing when `rows` is empty.
 *
 * **Usage:**
 * ```tsx
 * <SettingsSummary
 *   title="Sound Settings"
 *   rows={[
 *     { label: 'Duration', value: '8s' },
 *     { label: 'Prompt', value: longText, expandable: true },
 *   ]}
 * />
 * <SettingsSummary title="Change sound settings" rows={[]} modifiedFields={fields} footer={actions}>
 *   <SoundPreContent ... />
 * </SettingsSummary>
 * ```
 *
 * Rows marked `expandable` truncate long values and show a clickable "…" suffix
 * that toggles the full value.
 */
export interface SettingsRow {
  /** Left-aligned parameter name */
  label: string;
  /** Right-aligned parameter value */
  value: string;
  /** When true, long values truncate with a clickable "…" revealing the full value. */
  expandable?: boolean;
  /** Max characters before truncating an expandable value (default 48). */
  truncateAt?: number;
  /** Image shown as a thumbnail instead of the value; a click enlarges it in a window. */
  imageSrc?: string;
}

/** Text palette: `on-blue` for blue cards, `neutral` for frosted / theme surfaces (light + dark). */
type SettingsSummaryTone = 'on-blue' | 'neutral';

const TONE_COLORS: Record<SettingsSummaryTone, { muted: string; value: string }> = {
  'on-blue': { muted: 'var(--color-on-blue-muted)', value: 'var(--color-on-blue)' },
  neutral: { muted: 'var(--color-secondary-hover)', value: 'var(--foreground)' },
};

interface SettingsSummaryProps {
  /** Section title shown on the toggle button. */
  title?: string;
  /** Text palette (default `on-blue`). */
  tone?: SettingsSummaryTone;
  /**
   * Toggle chevron: `leading` (› / ⌄ before the title, default) or `trailing`
   * (⌄ after the title, flipped when open, as on Acoustic Metrics).
   */
  chevron?: 'leading' | 'trailing';
  /** Read-only label/value rows (ignored when `children` is given). */
  rows: SettingsRow[];
  /** Editable settings UI — replaces the read-only rows when provided. */
  children?: ReactNode;
  /** Actions pinned at the bottom of the editable settings (e.g. Regenerate). */
  footer?: ReactNode;
  /** Field keys edited since generation — their labels get a "*". */
  modifiedFields?: ReadonlySet<string>;
  /**
   * When set, a small warning-coloured reload icon right of the title restores
   * the settings of the last generation.
   */
  onRevert?: () => void;
  /** Whether the section starts expanded (uncontrolled mode). */
  defaultExpanded?: boolean;
  /** Controlled expanded state — pair with `onExpandedChange`. */
  expanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
  /** Short facts written right after the title, in the title's own size ("57 sounds · 0:36"). */
  meta?: ReactNode;
  /** Control at the end of the title line (e.g. an "Add" chip). With `meta` or `trailing`, the line shows even without rows. */
  trailing?: ReactNode;
}

export function SettingsSummary({
  title = 'Settings',
  rows,
  children,
  footer,
  modifiedFields,
  onRevert,
  defaultExpanded = false,
  expanded,
  onExpandedChange,
  tone = 'on-blue',
  chevron = 'leading',
  meta,
  trailing,
}: SettingsSummaryProps) {
  const colors = TONE_COLORS[tone];
  const [localExpanded, setLocalExpanded] = useState(defaultExpanded);
  const isExpanded = expanded ?? localExpanded;
  const toggleExpanded = () => {
    const next = !isExpanded;
    if (expanded === undefined) setLocalExpanded(next);
    onExpandedChange?.(next);
  };
  const [expandedRows, setExpandedRows] = useState<Set<string>>(() => new Set());

  const hasEditor = children !== undefined && children !== null;
  if (!hasEditor && rows.length === 0) {
    // Nothing to disclose: only the facts and the trailing control, on the same line as it would be.
    if (!meta && !trailing) return null;
    return (
      <div className="flex items-center gap-1.5">
        <span className="flex-1 min-w-0 truncate text-xxs" style={{ color: colors.muted }}>{meta}</span>
        {trailing}
      </div>
    );
  }

  const toggleRow = (label: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(label)) next.delete(label);
      else next.add(label);
      return next;
    });
  };

  return (
    <div>
      <div className="flex items-center gap-1.5">
        <button
          onClick={toggleExpanded}
          className="flex flex-1 min-w-0 items-center gap-1.5 text-left text-xxs transition-colors"
          style={{ color: colors.muted }}
          onMouseEnter={(e) => { e.currentTarget.style.color = colors.value; }}
          onMouseLeave={(e) => { e.currentTarget.style.color = colors.muted; }}
        >
          {chevron === 'leading' && (isExpanded
            ? <ChevronDown size={11} className="shrink-0" />
            : <ChevronRight size={11} className="shrink-0" />)}
          <span className="shrink-0">{title}</span>
          {meta && <span className="min-w-0 truncate">{'· '}{meta}</span>}
          {chevron === 'trailing' && (
            <ChevronDown size={12} className={`shrink-0 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
          )}
        </button>
        {onRevert && (
          <HoverTip label="Revert to the settings used for the last generation">
            <button
              type="button"
              onClick={onRevert}
              className="settings-revert-btn"
              aria-label="Revert settings"
            >
              <RotateCcw size={11} />
            </button>
          </HoverTip>
        )}
        {trailing}
      </div>
      {hasEditor && (
        <div
          className="card-collapse-body card-stack"
          style={!isExpanded ? { display: 'none' } : undefined}
        >
          <ModifiedFieldsProvider fields={modifiedFields}>
            {children}
          </ModifiedFieldsProvider>
          {footer}
        </div>
      )}
      {!hasEditor && isExpanded && (
        <div className="card-collapse-body card-stack--tight text-xxs">
          {rows.map((row) => {
            const isRowExpanded = expandedRows.has(row.label);
            const truncateAt = row.truncateAt ?? 48;
            const isLong = row.value.length > truncateAt;
            return (
              <div key={row.label} className="flex items-baseline justify-between gap-3">
                <span className="shrink-0" style={{ color: colors.muted }}>{row.label}</span>
                <span className="text-right break-words max-w-[70%]" style={{ color: colors.value }}>
                  {row.imageSrc ? (
                    <ImagePreviewButton src={row.imageSrc} name={row.value} size={IMAGE_PREVIEW.SUMMARY_THUMB_PX} />
                  ) : row.expandable && isLong ? (
                    <>
                      {isRowExpanded ? row.value : row.value.slice(0, truncateAt)}
                      <HoverTip label={isRowExpanded ? 'Collapse' : 'Show full value'}>
                        <button
                          onClick={() => toggleRow(row.label)}
                          className="transition-colors px-0.5 cursor-pointer"
                          style={{ color: colors.muted }}
                          aria-label={`${isRowExpanded ? 'Collapse' : 'Show full'} ${row.label}`}
                        >
                          …
                        </button>
                      </HoverTip>
                    </>
                  ) : (
                    row.value
                  )}
                </span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// ============================================================================
// Card settings derivation
// ============================================================================

const SOUND_TYPES: CardType[] = [
  'text-to-audio',
  'text-to-speech',
  'upload',
  'catalog',
  'sample-audio',
];

const SIMULATION_TYPES: CardType[] = [
  'resonance',
  'pyroomacoustics',
  'pffdtd',
  'hybrid',
  'import-irs',
];

const ANALYSIS_TYPES: CardType[] = [
  'audio',
  'text',
  'model-analysis',
  'scenario',
  'freeform',
];

/**
 * Short, per-card-type section title for the settings summary.
 */
export function getSettingsTitle(config: CardBaseConfig): string {
  if (SIMULATION_TYPES.includes(config.type)) return 'Simulation Settings';
  if (SOUND_TYPES.includes(config.type)) return 'Sound Settings';
  if (ANALYSIS_TYPES.includes(config.type)) return 'Analysis Settings';
  return 'Settings';
}

/**
 * Title of the editable settings section on a generated card.
 */
export function getEditableSettingsTitle(config: CardBaseConfig): string {
  if (SIMULATION_TYPES.includes(config.type)) return 'Change simulation settings';
  if (SOUND_TYPES.includes(config.type)) return 'Change sound settings';
  if (ANALYSIS_TYPES.includes(config.type)) return 'Change analysis settings';
  return 'Change settings';
}

/**
 * Derive a short, high-signal list of pre-generation settings rows from a card
 * config. Boolean parameters are shown only when true. Prompt/text values are
 * marked `expandable` so long prompts can be revealed on demand.
 */
export function getSettingsRows(config: CardBaseConfig): SettingsRow[] {
  const rows: SettingsRow[] = [];

  if (SIMULATION_TYPES.includes(config.type)) {
    const completedAt = 'completedAt' in config && typeof config.completedAt === 'number'
      ? config.completedAt
      : undefined;
    if (completedAt) {
      const date = new Date(completedAt);
      const pad = (value: number) => String(value).padStart(2, '0');
      rows.push({
        label: 'Generated',
        value: `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
      });
    }
  }

  if (config.type === 'pyroomacoustics') {
    const s = (config as PyroomAcousticsSimulationConfig).settings;
    rows.push({
      label: 'Simulation Mode',
      value: (PYROOMACOUSTICS_SIMULATION_MODE_NAMES as Record<string, string>)[outputChoice(s.simulation_mode, s)] ?? s.simulation_mode,
    });
    rows.push({ label: 'Max Order (ISM)', value: String(s.max_order) });
    if (s.ray_tracing) {
      rows.push({ label: 'Ray Tracing', value: 'Yes' });
      rows.push({ label: 'Rays', value: s.n_rays.toLocaleString() });
    }
    if (s.air_absorption) rows.push({ label: 'Air Absorption', value: 'Yes' });
    rows.push({ label: 'Parallel', value: s.parallel === false ? 'No' : 'Yes' });
    rows.push(...engineSummaryRows(s));
    return rows;
  }

  if (config.type === 'hybrid') {
    const hybrid = config as unknown as HybridSimulationConfig;
    const s = hybrid.settings;
    rows.push({ label: 'Simulation Mode', value: s.simulation_mode === 'foa' ? 'FOA' : 'Mono' });
    if (s.parts === 'wave' || s.parts === 'rays') {
      rows.push({ label: 'Parts', value: s.parts === 'wave' ? 'Wave-based only' : 'Ray tracing only' });
    }
    rows.push({
      label: s.parts === 'wave' ? 'Wave Up To' : 'Crossover',
      value: s.crossover_mode === 'manual'
        ? `${s.crossover_hz} Hz`
        : `${s.crossover_factor === 1 ? '' : `${s.crossover_factor} × `}Schroeder frequency`,
    });
    if (hybrid.hybridInfo && (hybrid.hybridInfo.parts ?? 'both') === 'both') rows.push({ label: 'Joined At', value: `${Math.round(hybrid.hybridInfo.crossover_hz)} Hz` });
    if (hybrid.hybridInfo) rows.push({ label: 'Wave Solved Up To', value: `${Math.round(hybrid.hybridInfo.wave_fmax)} Hz` });
    rows.push({ label: 'Points per Wavelength', value: String(s.ppw) });
    rows.push({ label: 'Wave IR Length', value: s.duration === null ? 'From the decay' : `${s.duration} s` });
    if (s.level_match) rows.push({ label: 'Level Match', value: 'Yes' });
    rows.push({ label: 'Max Order (ISM)', value: String(s.max_order) });
    if (s.ray_tracing) rows.push({ label: 'Rays', value: s.n_rays.toLocaleString() });
    if (s.air_absorption) rows.push({ label: 'Air Absorption', value: 'Yes' });
    rows.push(...engineSummaryRows(s));
    return rows;
  }

  if (config.type === 'pffdtd') {
    const s = (config as PffdtdSimulationConfig).settings;
    rows.push({ label: 'Simulation Mode', value: s.simulation_mode === 'foa' ? 'FOA' : 'Mono' });
    rows.push({ label: 'Max Frequency', value: `${s.fmax} Hz (band-limited)` });
    rows.push({ label: 'Grid Spacing', value: formatGridSpacing(s.fmax, s.ppw) });
    rows.push({ label: 'IR Length', value: s.duration === null ? 'From the decay' : `${s.duration} s` });
    if (s.air_absorption) rows.push({ label: 'Air Absorption', value: 'Yes' });
    return rows;
  }

  // import-irs and resonance expose no meaningful settings summary
  if (config.type === 'import-irs' || config.type === 'resonance') return rows;

  if (SOUND_TYPES.includes(config.type)) {
    const original = (config as unknown as { originalConfig?: SoundGenerationConfig }).originalConfig;
    if (original) {
      switch (config.type) {
        case 'text-to-audio':
          if (original.prompt) rows.push({ label: 'Prompt', value: original.prompt, expandable: true });
          rows.push({ label: 'Duration', value: `${original.duration}s` });
          rows.push({ label: 'Variants', value: String(original.seed_copies) });
          if (original.steps) rows.push({ label: 'Steps', value: String(original.steps) });
          break;
        case 'text-to-speech': {
          // Show only the CURRENTLY selected variant's prompt (not one row per
          // variant). The active variant is selectedVariants[card index].
          const speechLines = original.orchestrateMeta?.speechLines
            ?? original.scenarioSource?.speechLines
            ?? [];
          const originalIndex = (config as unknown as { originalIndex?: number }).originalIndex;
          let promptText = original.prompt;
          if (speechLines.length > 0) {
            const selectedIdx = originalIndex !== undefined
              ? (useAudioControlsStore.getState().selectedVariants[originalIndex] ?? 0)
              : 0;
            promptText = speechLines[selectedIdx] ?? speechLines[0] ?? original.prompt;
          }
          if (promptText) rows.push({ label: 'Prompt', value: promptText, expandable: true });
          if (original.voice_style) rows.push({ label: 'Style', value: original.voice_style, expandable: true });
          break;
        }
        case 'upload':
        case 'sample-audio': {
          const filename = original.uploadedAudioInfo?.filename;
          if (filename) rows.push({ label: 'File', value: filename, expandable: true });
          break;
        }
        case 'catalog': {
          const sound = original.selectedCatalogSound;
          if (sound?.name) rows.push({ label: 'Sound', value: sound.name, expandable: true });
          if (sound?.category) rows.push({ label: 'Category', value: sound.category });
          break;
        }
      }
    }
    return rows;
  }

  if (ANALYSIS_TYPES.includes(config.type)) {
    switch (config.type) {
      case 'audio':
        // deliberately no summary rows
        break;
      case 'text': {
        const c = config as TextAnalysisConfig;
        if (c.textInput) rows.push({ label: 'Prompt', value: c.textInput, expandable: true });
        if (c.useAnalysisResult) rows.push({ label: 'Use Analysis Result', value: 'Yes' });
        if (c.drawnArea) rows.push({ label: 'Placement', value: 'Drawn area' });
        break;
      }
      case 'model-analysis': {
        const c = config as AnalyzeModelConfig;
        if (c.userContext) rows.push({ label: 'Context', value: c.userContext, expandable: true });
        break;
      }
      case 'scenario': {
        const c = config as ScenarioConfig;
        if (c.userContext) rows.push({ label: 'Context', value: c.userContext, expandable: true });
        rows.push({ label: 'People', value: formatScenarioPeople(c) });
        rows.push({ label: SCENARIO_SURPRISE.LABEL, value: `${likelinessToSurprise(c.likeliness)}/${SIMPLE_MODE.SCENARIO_LIKELINESS_MAX}` });
        if (c.useAnalysisResult) rows.push({ label: 'Use Analysis Result', value: 'Yes' });
        break;
      }
      case 'freeform':
        break;
    }
  }

  return rows;
}
