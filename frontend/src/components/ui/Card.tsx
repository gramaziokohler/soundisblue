'use client';

/** Generic collapsible card shell for sound and analysis cards, with editable name, actions, status and generate button. */

import { useCallback, useRef, useState, useEffect, type ReactNode } from 'react';
import { Minus, X } from 'lucide-react';
import type { CardProps, CardBaseConfig } from '@/types/card';
import { CARD_TYPE_LABELS, CARD_TYPE_DESCRIPTIONS } from '@/types/card';
import { useNameEditing } from '@/utils/useNameEditing';
import { useCanEdit } from '@/hooks/useCanEdit';
import { GenerateButton, type GenerateStatus } from '@/components/ui/GenerateButton';
import { VariantsBar } from '@/components/ui/VariantsBar';
import { Notice } from '@/components/ui/Notice';
import { SettingsSummary, getSettingsTitle, getSettingsRows, getEditableSettingsTitle } from '@/components/ui/SettingsSummary';
import { InfoPopover } from '@/components/ui/InfoPopover';
import { DeleteConfirmButton } from '@/components/ui/DeleteConfirmButton';
import { IconButton } from '@/components/ui/IconButton';
import { OptionalShortcutTooltip, ariaKeyShortcuts } from '@/components/ui/ShortcutTooltip';
import { isModEnter, isTypingTarget } from '@/lib/shortcuts/keyboard-utils';
import { CardContextMenu } from '@/components/ui/CardContextMenu';
import { useRevealOnExpand } from '@/hooks/useRevealOnExpand';
import { CARD_REVEAL, CARD_REMOVE_CONFIRM_MS, type ShortcutId } from '@/utils/constants';

/**
 * Card Component
 *
 * A unified, reusable card UI component for Analysis and Sound generation tabs.
 *
 * **Features:**
 * - Collapse/expanded states with smooth transitions
 * - Editable name (double-click to edit)
 * - Common action buttons (close, reset, custom)
 * - Before/after generation content slots
 * - Loading and error states
 * - Automatic default name generation based on card type
 *
 * **Usage:**
 * ```tsx
 * <Card
 *   config={analysisConfig}
 *   index={0}
 *   isExpanded={true}
 *   hasResult={false}
 *   canRemove={true}
 *   onToggleExpand={handleToggle}
 *   onUpdateConfig={handleUpdate}
 *   onRemove={handleRemove}
 *   beforeContent={<ScenarioContent ... />}
 *   afterContent={<AnalysisResultContent ... />}
 * />
 * ```
 */

// ============================================================================
// Default Name Generation
// ============================================================================

/**
 * Get default name for a card based on its type and config
 */
function getCardDefaultName<TConfig extends CardBaseConfig>(
  config: TConfig,
  index: number
): string {
  // Check for file-based names first
  if ('modelFile' in config && config.modelFile) {
    return (config.modelFile as File).name;
  }
  if ('audioFile' in config && config.audioFile) {
    return (config.audioFile as File).name;
  }

  // Use CARD_TYPE_LABELS as single source of truth
  const baseName = CARD_TYPE_LABELS[config.type] || 'Item';
  if (config.type === 'text') {
    const textInput = (config as any).textInput as string | undefined;
    return textInput?.trim() || `${baseName} ${index + 1}`;
  }
  if (config.type === 'upload' || config.type === 'sample-audio') {
    const filename = (config as any).uploadedAudioInfo?.filename as string | undefined;
    if (filename) return filename.replace(/\.[^/.]+$/, '');
  }
  return baseName;
}

// ============================================================================
// Card Component
// ============================================================================

const DEFAULT_POWER_TITLES = { on: 'Disable simulation', off: 'Enable simulation' };

const NOOP = () => {};

/**
 * Card — resolves `readOnly` (explicit prop, else the public share view) and
 * strips every editing affordance before rendering.
 */
export function Card<TConfig extends CardBaseConfig>(props: CardProps<TConfig>) {
  const canEdit = useCanEdit();
  const readOnly = props.readOnly ?? !canEdit;
  if (!readOnly) return <CardView {...props} readOnly={false} />;
  return (
    <CardView
      {...props}
      readOnly
      canRemove={false}
      onRemove={NOOP}
      onUpdateConfig={NOOP}
      onRun={undefined}
      onCancel={undefined}
      onRegenerate={undefined}
      onRevertSettings={undefined}
      onDoneAction={undefined}
      settingsContent={undefined}
      showSettingsSummary={false}
      footerPrefix={undefined}
      footerSuffix={undefined}
      variants={props.variants ? { ...props.variants, onDelete: undefined, onAdd: undefined, onRegenerateVariant: undefined } : props.variants}
    />
  );
}

function CardView<TConfig extends CardBaseConfig>({
  readOnly,
  config,
  index,
  isExpanded,
  hasResult,
  isRunning = false,
  progress = 0,
  status,
  progressLanes,
  error,
  color = 'primary' as const,
  defaultName,
  collapsedInfo,
  isPlayingCollapsedInfo = false,
  version,
  showIndex = true,
  canRemove = true,
  closeButtonTitle = 'Remove',
  closeButtonShortcut,
  removeConfirmMessage,
  customButtons,
  headerPrefix,
  headerBadge,
  footerPrefix,
  footerSuffix,
  footerNote,
  // Simulation action button props
  onRun,
  onCancel,
  actionButtonLabel = 'Start Simulation',
  runProgressInBody = false,
  actionButtonDisabled = false,
  actionIsAi = false,
  actionButtonDisabledReason,
  doneActionLabel,
  onDoneAction,
  onToggleExpand,
  onUpdateConfig,
  onRemove,
  onDismissError,
  onDoubleClickCard,
  onReduce,
  onTogglePower,
  isPoweredOn = false,
  powerTitles = DEFAULT_POWER_TITLES,
  beforeContent,
  afterContent,
  loadingContent,
  keepContentMountedWhenCollapsed = false,
  dimmed = false,
  variants,
  showVariantsPreGen = false,
  showVariantsPostGen = false,
  showSettingsSummary = true,
  settingsContent,
  settingsDirty = false,
  onRegenerate,
  onRevertSettings,
  modifiedSettings,
  onSettingsExpandedChange,
  beforeSettingsSummary,
  description,
  renameRequest,
}: CardProps<TConfig>) {
  // Compute default name if not provided
  const computedDefaultName = defaultName || getCardDefaultName(config, index);
  const baseName = config.display_name || computedDefaultName;
  const displayName = showIndex ? `${index + 1}. ${baseName}` : baseName;

  // Card info popover text — per-card override falls back to the type description.
  const cardDescription = description ?? CARD_TYPE_DESCRIPTIONS[config.type];

  // Name editing hook
  const handleSaveName = useCallback((newName: string) => {
    onUpdateConfig(index, { display_name: newName } as Partial<TConfig>);
  }, [index, onUpdateConfig]);

  const {
    isEditing: isEditingName,
    startEdit,
    inputProps,
  } = useNameEditing({
    initialValue: baseName,
    onSave: handleSaveName,
  });

  // CSS custom properties scoped to this card for child theming
  const cardColorStyle = {
    '--card-color': `var(--color-${color})`,
    '--card-color-hover': `var(--color-${color}-hover)`,
    '--card-color-light': `var(--color-${color}-light)`,
    '--card-color-lighter': `var(--color-${color}-lighter)`,
    
    accentColor: `var(--color-${color})`,
  } as React.CSSProperties;

  // The shell turns blue (frosted, --blue-glass-strong) once a result exists —
  // signals "generated". A reduced (collapsed) generated card is the same card
  // on the lighter --blue-glass. An error (e.g. a failed regenerate) keeps the
  // blue shell; the red border + Notice flag it.
  const isGenerated = hasResult;
  const isReduced = isGenerated && !isExpanded;
  // Everything drawn on the blue (expanded or reduced) uses the on-blue palette.
  const onBlue = isGenerated;
  // Floating (Simple-mode) card: reduce always visible in the header, remove
  // moves to a confirmed trash button at the bottom right.
  const isFloating = !!onReduce;

  // Build Tailwind class names
  const cardClassName = [
    'relative border card-frame transition-all duration-200',
    onBlue
      ? `card-generated backdrop-blur-lg backdrop-saturate-150${isReduced ? ' card-reduced' : ''}`
      : 'bg-surface border-border',
    error ? 'border-error' : '',
  ].filter(Boolean).join(' ');

  const titleClassName = [
    `flex-1 text-left text-xs font-sans font-medium transition-opacity group`,
    onBlue ? 'text-on-blue' : 'text-foreground',
  ].filter(Boolean).join(' ');

  // Tracks the expansion state captured at the first click of a potential double-click sequence,
  // so we can restore the original state when the second click fires.
  const stateAtFirstClickRef = useRef<boolean | null>(null);

  // Options that mount content below them scroll it into view (card body / sidebar).
  const rootRef = useRef<HTMLDivElement>(null);
  useRevealOnExpand(rootRef);

  // Right-click context menu state
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number } | null>(null);

  // A bubble's "Rename" opens its card and asks for the title editor (seq bump).
  const lastRenameRequestRef = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (renameRequest === undefined || renameRequest === lastRenameRequestRef.current) return;
    lastRenameRequestRef.current = renameRequest;
    if (!readOnly) startEdit();
  }, [renameRequest, readOnly, startEdit]);

  // Button handlers
  // Single click (e.detail=1): toggle expand/collapse.
  // Double click (e.detail≥2, only when onDoubleClickCard is provided): zoom to sphere.
  //   Click 1 already toggled the card; on click 2 we restore the card to its
  //   pre-double-click state so double-click always ends with the card expanded.
  const handleToggleClick = useCallback((e: React.MouseEvent) => {
    if (e.detail >= 2 && onDoubleClickCard) {
      if (stateAtFirstClickRef.current === true) {
        // Card was expanded; click 1 collapsed it → re-expand to restore
        onToggleExpand(index);
      }
      // If card was collapsed, click 1 expanded it → already expanded → no toggle needed
      onDoubleClickCard(index);
      stateAtFirstClickRef.current = null;
    } else {
      if (onDoubleClickCard) {
        stateAtFirstClickRef.current = isExpanded; // capture before the toggle
      }
      onToggleExpand(index);
    }
  }, [index, isExpanded, onToggleExpand, onDoubleClickCard]);

  // The close button asks once ("Remove?") before removing; the question drops after a moment.
  const [confirmingRemove, setConfirmingRemove] = useState(false);
  useEffect(() => {
    if (!confirmingRemove) return;
    const timer = window.setTimeout(() => setConfirmingRemove(false), CARD_REMOVE_CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [confirmingRemove]);

  const handleRemoveClick = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmingRemove(true);
  }, []);

  const handleConfirmRemove = useCallback((e: React.MouseEvent) => {
    e.stopPropagation();
    setConfirmingRemove(false);
    onRemove(index);
  }, [index, onRemove]);

  // Double-click on the card body (outside the header) → zoom to sphere.
  // Skips interactive elements (buttons, inputs, sliders, links) so content UI still works.
  const handleCardDoubleClick = useCallback((e: React.MouseEvent) => {
    if (!onDoubleClickCard) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, input, select, textarea, a')) return;
    onDoubleClickCard(index);
  }, [index, onDoubleClickCard]);

  // Right-click on the card → show context menu
  const handleContextMenu = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setContextMenu({ x: e.clientX, y: e.clientY });
  }, []);

  // Render content based on state
  // Note: Error display is handled at the Card level (shown before content)
  // to keep all configuration visible when errors occur.
  const renderContent = () => {
    if (isRunning && loadingContent) {
      return (
        <div className="flex items-center justify-center p-4 text-secondary-hover text-xs">
          {loadingContent}
        </div>
      );
    }

    if (hasResult && afterContent) {
      return afterContent;
    }

    return beforeContent;
  };

  // Variants bar — shown in the pre-gen or post-gen state depending on the
  // corresponding toggle. Card owns the state-awareness (hasResult); the parent
  // owns the data + callbacks.
  const showVariantsBar = !!variants && (hasResult ? showVariantsPostGen : showVariantsPreGen);
  const versionTitle = Array.isArray(version) ? version.join(' · ') : version;

  // Unified run/stop/progress state for the bottom bar — derived entirely from
  // existing store-driven props (no local state / AbortController).
  const generateStatus: GenerateStatus = isRunning
    ? 'generating'
    : hasResult
      ? 'done'
      : 'idle';
  // A generated card whose settings were edited since generation offers
  // "Regenerate" (+ "Revert") inside its settings box.
  const canRegenerate = hasResult && settingsDirty && !!onRegenerate && !isRunning;
  const runAction = canRegenerate ? onRegenerate : generateStatus === 'idle' ? onRun : undefined;
  // Ctrl/Cmd+Enter in any text field inside the card = click the Generate /
  // Run / Regenerate button. Only while that button is actually clickable.
  const canSubmitFromKeyboard = isExpanded && !!runAction && !actionButtonDisabled;

  // Settings section open state — owned here so Regenerate can fold it away.
  const [settingsExpanded, setSettingsExpanded] = useState(false);
  const regenerateBarRef = useRef<HTMLDivElement>(null);

  // Report edit mode (settings open on a generated card) to the parent. Ref so an
  // inline callback prop doesn't re-fire the effect on every render.
  const onSettingsExpandedChangeRef = useRef(onSettingsExpandedChange);
  useEffect(() => { onSettingsExpandedChangeRef.current = onSettingsExpandedChange; }, [onSettingsExpandedChange]);
  // Only a visible settings section counts — a collapsed card is never editing.
  const settingsOpen = isExpanded && hasResult && settingsExpanded;
  useEffect(() => {
    onSettingsExpandedChangeRef.current?.(settingsOpen);
  }, [settingsOpen]);
  useEffect(() => () => onSettingsExpandedChangeRef.current?.(false), []);

  // When an edit first surfaces Regenerate, bring it into view if the card
  // overflows its scroll container ('nearest' = no scroll when already visible).
  useEffect(() => {
    if (!canRegenerate || !settingsExpanded) return;
    regenerateBarRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }, [canRegenerate, settingsExpanded]);

  const handleRunAction = useCallback(async () => {
    if (canRegenerate) setSettingsExpanded(false);
    await runAction?.();
  }, [runAction, canRegenerate]);
  const handleCardKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.defaultPrevented || !isModEnter(e) || !isTypingTarget(e.target)) return;
    if (!canSubmitFromKeyboard) return;
    e.preventDefault();
    e.stopPropagation();
    void handleRunAction();
  }, [canSubmitFromKeyboard, handleRunAction]);

  const showFooterPrefix = !!footerPrefix && generateStatus !== 'generating';
  const showFooterSuffix = !!footerSuffix && generateStatus !== 'generating';
  const showFooterExtras = showFooterPrefix || showFooterSuffix;
  const showFooterNote = !!footerNote && isExpanded && generateStatus === 'done';
  const showVersion = isExpanded && !!versionTitle;
  const showFooterRemove = isFloating && canRemove;
  // `empty:hidden`: a note component that renders nothing takes no row (nor the shell's gap).
  const footerNoteEl = (
    <div className={`text-xxs min-w-0 truncate empty:hidden ${onBlue ? 'text-on-blue-muted' : 'text-text-3'}`}>
      {footerNote}
    </div>
  );

  return (
    <div
      ref={rootRef}
      className={cardClassName}
      onDoubleClick={handleCardDoubleClick}
      onContextMenu={readOnly ? undefined : handleContextMenu}
      onKeyDown={handleCardKeyDown}
      style={{
        ...cardColorStyle,
        ...(error ? { borderColor: `var(--color-error)` } : {}),
        ...(dimmed ? { filter: 'brightness(0.55)' } : {}),
      }}
    >
      {/* Uniform inset from the card border on all sides (--card-inset) — keeps
          spacing consistent across pending/generated states and regardless of
          content. Column gap (--card-gap-header) spaces header / body / footer. */}
      <div className="card-shell flex flex-col min-w-0" style={{ gap: 'var(--card-gap-header)' }}>
      {/* Header - Click to expand/collapse.
           Double-click to zoom — stops propagation so the outer card's onDoubleClick doesn't fire twice. */}
      <div
        {...{ [CARD_REVEAL.IGNORE_ATTR]: '' }}
        className="group relative z-10 flex items-center justify-between gap-2 cursor-pointer"
        onClick={!isEditingName ? handleToggleClick : undefined}
        onDoubleClick={e => e.stopPropagation()}
        style={{ userSelect: 'none' }}
      >
        {/* Header prefix slot — e.g., entity link button */}
        {headerPrefix && (
          <div className="flex-shrink-0" onClick={e => e.stopPropagation()}>
            {headerPrefix}
          </div>
        )}

        {/* Power button — always visible, left of the title: turns the card's
            effect (e.g. a simulation's auralization) on / off */}
        {onTogglePower && (
          <div className="flex-shrink-0 self-start">
            <CardButton
              icon={<PowerIcon />}
              title={isPoweredOn ? powerTitles.on : powerTitles.off}
              onClick={(e) => { e.stopPropagation(); onTogglePower(); }}
              active={isPoweredOn}
              onBlueBackground={onBlue}
            />
          </div>
        )}

        {/* Title + pen */}
        <div className="flex items-center gap-2 flex-1 min-w-0">
          {/* Title / edit input */}
          {isEditingName ? (
            <input
              {...inputProps}
              onClick={e => e.stopPropagation()}
              className={`flex-1 text-xs font-medium px-2 py-1 rounded-lg border outline-none focus:ring-1 ${
                onBlue ? 'xyz-input on-blue' : 'bg-background text-foreground'
              }`}
              style={{
                ...(onBlue ? {} : { borderColor: 'var(--card-color)' }),
                userSelect: 'text',
                // @ts-expect-error -- CSS custom property for focus ring
                '--tw-ring-color': onBlue ? 'var(--color-on-blue)' : 'var(--card-color)',
              }}
            />
          ) : (
            <div
              className={`${titleClassName} min-w-0 overflow-hidden`}
              title={displayName}
            >
              <div className="flex items-center gap-1.5 min-w-0">
                <div className="truncate">
                  {displayName}
                </div>
                {isExpanded && headerBadge && (
                  // Empty title: keep the title's native tooltip off the badge (it has its own).
                  <div className="flex-shrink-0" title="" onClick={e => e.stopPropagation()}>
                    {headerBadge}
                  </div>
                )}
              </div>
              {!isExpanded && collapsedInfo && (
                <div
                  className={`text-xxs card-title-info ${onBlue ? '' : 'text-primary'}`}
                  style={onBlue ? { color: 'var(--color-on-blue)' } : undefined}
                >
                  {collapsedInfo}
                </div>
              )}
              {!isExpanded && isPlayingCollapsedInfo && (
                <div className="text-xxs card-title-info italic text-warning">
                  playing
                </div>
              )}
            </div>
          )}
        </div>

        {/* Action buttons — always rendered (dimmed at rest) so the title never shifts
            on hover. self-start keeps them aligned with the title row (higher) instead
            of centered against a taller title+info block. */}
        <div className="flex items-center gap-1 flex-shrink-0 self-start">
          {/* Reduce button — floating (Simple-mode) cards fold back into their bubble */}
          {onReduce && (
            <IconButton
              icon={<Minus />}
              label="Reduce"
              onClick={(e) => { e.stopPropagation(); onReduce(); }}
              onBlue={onBlue}
            />
          )}

          {/* Close button (floating cards use the bottom-right trash instead): asks once before removing */}
          {canRemove && !isFloating && (confirmingRemove ? (
            <button
              type="button"
              autoFocus
              className="icon-btn-confirm"
              aria-label={`${closeButtonTitle}?`}
              onClick={handleConfirmRemove}
              onBlur={() => setConfirmingRemove(false)}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                setConfirmingRemove(false);
              }}
            >
              Remove?
            </button>
          ) : (
            <IconButton
              icon={<X />}
              label={closeButtonTitle}
              onClick={handleRemoveClick}
              shortcut={isExpanded ? closeButtonShortcut : undefined}
              danger
              onBlue={onBlue}
            />
          ))}
        </div>
      </div>

      {/* Expanded content — kept mounted (hidden) instead of unmounted when
          `keepContentMountedWhenCollapsed` is set, so content that owns a live
          resource (e.g. a playing WaveSurfer instance) survives collapse/expand
          without being destroyed and recreated. */}
      {(isExpanded || keepContentMountedWhenCollapsed) && (
        <div
          className="flex flex-col min-w-0"
          style={{
            gap: 'var(--card-gap-header)',
            ...(!isExpanded ? { display: 'none' } : undefined),
          }}
        >
          <div className="card-stack max-h-[min(480px,55dvh)] overflow-y-auto relative z-[1]">
            {renderContent()}

            {/* Variants bar — letter-square selector (pre-gen speech lines / post-gen audio variants) */}
            {showVariantsBar && variants && (
              <VariantsBar {...variants} onBlueBackground={onBlue} />
            )}

            {/* Error display - shown before content but keeps configuration visible */}
            {error && (
              <Notice
                type="error"
                variant="bar"
                message={error}
                onDismiss={onDismissError ? () => onDismissError(index) : undefined}
              />
            )}
          </div>

          {/* Settings section — editable settings (settingsContent) or a read-only
              recap, pinned below scrollable content, above the footer bar */}
          {beforeSettingsSummary}
          {showSettingsSummary && hasResult && (
            <SettingsSummary
              title={settingsContent ? getEditableSettingsTitle(config) : getSettingsTitle(config)}
              rows={settingsContent ? [] : getSettingsRows(config)}
              modifiedFields={modifiedSettings}
              expanded={settingsExpanded}
              onExpandedChange={setSettingsExpanded}
              onRevert={canRegenerate ? onRevertSettings : undefined}
              footer={canRegenerate ? (
                // Same footerPrefix (e.g. source / listener / material dots) as the Run footer.
                <div
                  ref={regenerateBarRef}
                  className={showFooterPrefix ? 'flex items-stretch gap-1.5 overflow-visible' : undefined}
                >
                  {showFooterPrefix ? footerPrefix : null}
                  <div className={showFooterPrefix ? 'min-w-0 flex-1' : undefined}>
                    <GenerateButton
                      shortcut={canSubmitFromKeyboard ? 'SUBMIT_PROMPT' : undefined}
                      status="idle"
                      progress={0}
                      label="Regenerate"
                      isAi={actionIsAi}
                      disabled={actionButtonDisabled}
                      disabledReason={actionButtonDisabledReason}
                      onGenerate={handleRunAction}
                    />
                  </div>
                </div>
              ) : undefined}
            >
              {settingsContent}
            </SettingsSummary>
          )}
        </div>
      )}

      {/* Bottom bar — unified run / stop / progress UI. Always visible while
          generating (both expanded and reduced states); idle/done actions only
          show when the card is expanded (nothing actionable in reduced state). */}
      {((generateStatus === 'generating' && !(runProgressInBody && isExpanded)) ||
        (isExpanded && generateStatus === 'idle' && !!onRun) ||
        (isExpanded && generateStatus === 'done' && !!doneActionLabel && !!onDoneAction)) && (
        <div
          className={showFooterExtras ? 'flex items-stretch gap-1.5 overflow-visible' : undefined}
        >
          {showFooterPrefix ? footerPrefix : null}
          <div className={showFooterExtras ? 'min-w-0 flex-1' : undefined}>
            <GenerateButton
              shortcut={canSubmitFromKeyboard && generateStatus === 'idle' ? 'SUBMIT_PROMPT' : undefined}
              status={generateStatus}
              progress={progress}
              statusText={status}
              lanes={progressLanes}
              label={actionButtonLabel}
              isAi={actionIsAi}
              disabled={actionButtonDisabled}
              disabledReason={actionButtonDisabledReason}
              onGenerate={onRun ? handleRunAction : undefined}
              onStop={onCancel}
              doneLabel={doneActionLabel}
              onDoneAction={onDoneAction}
            />
          </div>
          {showFooterSuffix ? footerSuffix : null}
        </div>
      )}

      {/* Footer row: note + version/info (bottom-left, truncated to the space
          left) and, on floating cards, the confirmed remove (bottom-right) */}
      {(showFooterNote || showVersion || showFooterRemove) && (
        <div className="flex items-center justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            {showFooterNote && footerNoteEl}
            {showVersion && (
              <div className="flex items-center gap-1 min-w-0">
                <div
                  className={`text-xxs min-w-0 truncate ${onBlue ? 'text-on-blue-muted' : 'text-text-3'}`}
                  title={versionTitle}
                >
                  {versionTitle}
                </div>
                {/* Info ("i") popover — right after the version text, only on
                    cards that expose a version. */}
                <div className="flex-shrink-0">
                  <InfoPopover
                    title={CARD_TYPE_LABELS[config.type]}
                    text={cardDescription}
                    label={`Info: ${CARD_TYPE_LABELS[config.type]}`}
                    compact
                  />
                </div>
              </div>
            )}
          </div>
          {showFooterRemove && (
            <div className="flex-shrink-0">
              <DeleteConfirmButton
                title={closeButtonTitle}
                message={removeConfirmMessage ?? `${closeButtonTitle}?`}
                onConfirm={() => onRemove(index)}
                onBlueBackground={onBlue}
              />
            </div>
          )}
        </div>
      )}
      </div>

      {/* Right-click context menu — portaled to <body> (CardContextMenu) so it escapes the
          card's stacking context: dimmed cards' `filter` would trap it behind other cards. */}
      {contextMenu && (
        <CardContextMenu
          x={contextMenu.x}
          y={contextMenu.y}
          items={customButtons ?? []}
          onRename={isEditingName ? undefined : startEdit}
          onBlueBackground={onBlue}
          onClose={() => setContextMenu(null)}
        />
      )}
    </div>
  );
}

// ============================================================================
// Sub-components
// ============================================================================

export interface CardButtonProps {
  icon: ReactNode;
  title: string;
  onClick: (e: React.MouseEvent) => void;
  disabled?: boolean;
  variant?: 'default' | 'close' | 'primary';
  /** "On" state (e.g. power): solid card-color background, inverted icon. */
  active?: boolean;
  /** Recolors the icon for legibility on a solid-blue generated card. */
  onBlueBackground?: boolean;
  /** Keyboard shortcut — replaces the native title with a ShortcutTooltip. */
  shortcut?: ShortcutId;
}

export function CardButton({ icon, title, onClick, disabled = false, variant = 'default', active = false, onBlueBackground = false, shortcut }: CardButtonProps) {
  const variantClasses = {
    default: 'text-secondary-hover hover:bg-secondary-light hover:text-foreground',
    close: 'text-secondary-hover hover:bg-error-light hover:text-error',
    primary: 'text-primary hover:bg-primary-light hover:text-primary',
  };

  const button = (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`w-5 h-5 flex items-center justify-center rounded-full transition-colors ${
        onBlueBackground ? `on-blue-btn ${variant === 'close' ? 'close' : ''}` : active ? '' : variantClasses[variant]
      } ${active ? 'power-btn--on' : ''} ${disabled ? 'opacity-40 cursor-not-allowed' : 'cursor-pointer'}`}
      title={shortcut ? undefined : title}
      aria-label={title}
      aria-pressed={active || undefined}
      aria-keyshortcuts={ariaKeyShortcuts(shortcut)}
    >
      {icon}
    </button>
  );
  return <OptionalShortcutTooltip shortcut={shortcut} label={title}>{button}</OptionalShortcutTooltip>;
}

// ============================================================================
// Icons
// ============================================================================

function PowerIcon() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" className="w-3 h-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round">
      <path d="M12 2v10" />
      <path d="M18.4 6.6a9 9 0 1 1-12.77.04" />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <span className="text-lg leading-none">×</span>
  );
}

