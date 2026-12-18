"use client";

/** Panel a Simple-mode bubble expands into, with an editable title, power toggle, reduce and confirmed remove. */

import { useEffect, type CSSProperties, type ReactNode } from "react";
import { Minus } from "lucide-react";
import { PowerGlyph, type PowerIconKind } from "@/components/ui/PowerGlyph";
import { DeleteConfirmButton } from "@/components/ui/DeleteConfirmButton";
import { OptionalHoverTip } from "@/components/ui/HoverTip";
import { IconButton } from "@/components/ui/IconButton";
import { useNameEditing } from "@/utils/useNameEditing";
import { SIMPLE_MODE } from "@/utils/constants";
import { useCanEdit } from "@/hooks/useCanEdit";

export interface BubblePanelProps {
  /** Header title; omit for a header-less panel (the content brings its own). */
  title?: ReactNode;
  /** Full title shown as a hover tip when the header title is trimmed or overflows. */
  titleTooltip?: string;
  /** Makes a string `title` editable inline (double-click it; Enter saves, Esc cancels). */
  onRename?: (name: string) => void;
  /** Start editing the title from outside (e.g. a context-menu "Rename"); also on mount. */
  renameRequested?: boolean;
  /** Called once a `renameRequested` edit has started — the owner clears its request. */
  onRenameRequestHandled?: () => void;
  /** Muted line under the title. */
  subtitle?: ReactNode;
  /** Extra header buttons, rendered before reduce / remove. */
  actions?: ReactNode;
  /** "−" button — collapse the panel back into its bubble. */
  onReduce?: () => void;
  /** Bottom-right trash button — remove the underlying item (after confirmation). */
  onRemove?: () => void;
  removeTitle?: string;
  /** Confirmation question shown above the trash button. */
  removeConfirmMessage?: string;
  /** Power button left of the title (same control as the bubble's flyout). */
  onTogglePower?: () => void;
  powered?: boolean;
  powerTitle?: string;
  /** Power button icon: the power symbol (default) or an eye (scenes: show / hide). */
  powerIcon?: PowerIconKind;
  /** Disable the remove button (e.g. while a workflow runs). */
  removeDisabledReason?: string;
  /** Extra footer buttons, rendered left of the trash button. */
  footerActions?: ReactNode;
  /** Small muted line at the bottom-left of the footer (same spot as a card's `footerNote`). */
  footerNote?: ReactNode;
  /** Panel positioning (fixed/absolute coordinates) supplied by the owning column. */
  style?: CSSProperties;
  /** DOM id on the panel (e.g. `bubblePanelId(...)` for a BubbleLink). */
  id?: string;
  width?: number | string;
  ariaLabel: string;
  children: ReactNode;
}

/**
 * BubblePanel Component
 *
 * Floating frosted panel that a Simple-mode bubble expands into (the glass is a layer of its own, `.bubble-panel__glass`). Compact header
 * (power, title, optional actions, reduce) over a scrollable, clamped-fluid
 * body, and a bottom-right trash button that confirms before removing
 * (optional `footerActions` sit left of it, an optional `footerNote` bottom-left). With `onRename`, a string title
 * is edited inline (double-click it, or set `renameRequested`).
 *
 * Usage:
 * ```tsx
 * <BubblePanel
 *   ariaLabel="Office lunch sounds"
 *   title="Office lunch"
 *   onReduce={() => setOpen(null)}
 *   onRemove={() => removeScene(index)}
 *   removeConfirmMessage="Remove this scene and its sounds?"
 *   style={{ position: 'fixed', left: 64, top: 40 }}
 * >
 *   <SoundGenerationSection {...props} />
 * </BubblePanel>
 * ```
 */
export function BubblePanel({
  title,
  titleTooltip,
  onRename: onRenameProp,
  renameRequested = false,
  onRenameRequestHandled,
  subtitle,
  actions,
  onReduce,
  onRemove: onRemoveProp,
  removeTitle = "Remove",
  removeConfirmMessage,
  removeDisabledReason,
  footerActions,
  footerNote,
  onTogglePower,
  powered = false,
  powerTitle,
  powerIcon = "power",
  style,
  id,
  width = SIMPLE_MODE.PANEL_WIDTH,
  ariaLabel,
  children,
}: BubblePanelProps) {
  // Share view: panels are never renamed or removed.
  const canEdit = useCanEdit();
  const onRename = canEdit ? onRenameProp : undefined;
  const onRemove = canEdit ? onRemoveProp : undefined;
  const hasHeader = title !== undefined || actions || onReduce || onTogglePower;
  const canRename = !!onRename && typeof title === "string";
  const { isEditing, startEdit, inputProps } = useNameEditing({
    initialValue: typeof title === "string" ? title : "",
    onSave: (name) => onRename?.(name),
  });
  useEffect(() => {
    if (!renameRequested) return;
    if (canRename) startEdit();
    onRenameRequestHandled?.();
  }, [renameRequested, canRename, startEdit, onRenameRequestHandled]);
  // Tip only when something is hidden: a shortened title (always) or a CSS ellipsis (only while cut).
  const titleTipText = titleTooltip ?? (typeof title === "string" ? title : undefined);
  const titleIsTrimmed = titleTooltip !== undefined && typeof title === "string" && titleTooltip !== title;
  return (
    <section
      id={id}
      className="bubble-panel"
      style={{ width, maxHeight: SIMPLE_MODE.PANEL_MAX_HEIGHT, zIndex: SIMPLE_MODE.Z_INDEX, ...style }}
      aria-label={ariaLabel}
    >
      {/* The frosted glass is its own layer, not a backdrop-filter on the panel: a panel that filters its
          backdrop becomes the backdrop of everything inside it, so a blurred band in it (a sticky list header,
          the action footer) would blur only the panel's tint and show as a flat lighter stripe. */}
      <div aria-hidden="true" className="bubble-panel__glass backdrop-blur-lg backdrop-saturate-150" />
      {hasHeader && (
        <header className="bubble-panel__header">
          {onTogglePower && (
            <OptionalHoverTip label={powerTitle}>
              <button
                type="button"
                className={`bubble-power${powered ? " power-btn--on" : ""}`}
                style={{ width: SIMPLE_MODE.FLYOUT_POWER_SIZE, height: SIMPLE_MODE.FLYOUT_POWER_SIZE }}
                onClick={onTogglePower}
                aria-label={powerTitle ?? "Power"}
                aria-pressed={powered}
              >
                <PowerGlyph kind={powerIcon} on={powered} />
              </button>
            </OptionalHoverTip>
          )}
          <div className="min-w-0 flex-1">
            {canRename && isEditing ? (
              <input
                {...inputProps}
                className="bubble-panel__title bubble-panel__title-input"
                aria-label="Scene name"
                onFocus={(e) => e.currentTarget.select()}
              />
            ) : (
              title !== undefined && (
                <OptionalHoverTip label={titleTipText} onlyWhenTruncated={!titleIsTrimmed}>
                  <div
                    className="bubble-panel__title truncate"
                    onDoubleClick={canRename ? startEdit : undefined}
                  >
                    {title}
                  </div>
                </OptionalHoverTip>
              )
            )}
            {subtitle && <div className="bubble-panel__subtitle truncate">{subtitle}</div>}
          </div>
          {actions}
          {onReduce && (
            <IconButton icon={<Minus />} label="Collapse" onClick={onReduce} />
          )}
        </header>
      )}
      <div className="bubble-panel__body">{children}</div>
      {(onRemove || footerActions || footerNote) && (
        <footer className="bubble-panel__footer">
          {footerNote && <div className="bubble-panel__footer-note text-xxs text-text-3">{footerNote}</div>}
          {footerActions}
          {onRemove && (
            <DeleteConfirmButton
              title={removeTitle}
              message={removeConfirmMessage ?? `${removeTitle}?`}
              onConfirm={onRemove}
              disabledReason={removeDisabledReason}
            />
          )}
        </footer>
      )}
    </section>
  );
}
