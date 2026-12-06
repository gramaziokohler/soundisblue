"use client";

/**
 * CardSelect Component
 *
 * Custom dropdown matching the card design system (`.select-trigger` /
 * `.select-menu` / `.select-opt` in the Reference). A button-like trigger with a
 * rotating chevron reveals a floating option menu rendered through a portal to
 * `<body>`, so it is never clipped by the card's `overflow` scroll container and
 * always fits the viewport (opens upward when there is no room below). Replaces
 * the native `<select>` everywhere so all dropdowns share one visual language.
 * When there are `CARD_SELECT_INLINE_MAX_OPTIONS` or fewer choices, renders
 * `TextSelect` instead (horizontal plain-text labels).
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import type { CSSProperties } from "react";
import { createPortal } from "react-dom";
import { CARD_SELECT_INLINE_MAX_OPTIONS } from "@/utils/constants";
import { computeMenuPlacement, computeSideMenuPlacement } from "@/utils/menuPlacement";
import { TextSelect } from "@/components/ui/TextSelect";
import { HoverTip } from "@/components/ui/HoverTip";

export interface CardSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
  title?: string;
  style?: CSSProperties;
  /** Small filled circle shown at the left of the option (and trigger when selected). */
  badgeColor?: string;
}

export interface CardSelectProps {
  /** Colour of the selected chip when the options show inline (TextSelect); default primary. */
  accentColor?: string;
  value: string;
  onChange: (value: string) => void;
  options: CardSelectOption[];
  placeholder?: string;
  disabled?: boolean;
  className?: string;
  compact?: boolean;
  triggerStyle?: CSSProperties;
  menuMaxHeight?: number;
  forceMenu?: boolean;
  /** Shrink trigger to selected label width. Pair with `alignMenu="right"` in tight rows. */
  fitContent?: boolean;
  alignMenu?: "left" | "right";
  menuHeader?: ReactNode;
  /** Sticky row below the options (e.g. "New …" actions); receives a callback that closes the menu. */
  menuFooter?: (close: () => void) => ReactNode;
  /**
   * Replaces the option list, header and footer with custom content in the same portaled popover
   * (e.g. the material picker). Receives a callback that closes the menu; the options still resolve
   * the trigger's label. Needs `menuContentWidth`.
   */
  menuContent?: (close: () => void) => ReactNode;
  /**
   * Width in px of the popover when `menuContent` is set (own width, not the trigger's); clamped to the viewport.
   * Such a popover is placed by its measured height (below, above, or shifted to stay on screen), follows the
   * window size and its own content height, and is a flex column: the content decides which part shrinks.
   */
  menuContentWidth?: number;
  /**
   * For a `menuContent` popover: the element to open beside (e.g. the floating panel the trigger is in),
   * on its right or left, whichever has room, so the popover does not cover that element. When neither
   * side is wide enough the popover opens above or below the trigger as usual.
   */
  menuBeside?: () => HTMLElement | null;
  onOpenChange?: (open: boolean) => void;
  onOptionMouseEnter?: (option: CardSelectOption, e: React.MouseEvent<HTMLDivElement>) => void;
  onOptionMouseLeave?: () => void;
  onTriggerMouseEnter?: (e: React.MouseEvent<HTMLButtonElement>) => void;
  onTriggerMouseLeave?: () => void;
  /** Max width of the trigger; label truncates with ellipsis when exceeded. */
  triggerMaxWidth?: number | string;
  /** Max width of the dropdown menu. */
  menuMaxWidth?: number | string;
  /**
   * `trigger` — menu matches trigger width (default for full-width selects).
   * `content` — menu sizes to the longest option (independent of trigger width).
   */
  menuWidth?: "trigger" | "content";
  /** Badge color on the trigger when a value is selected (overrides option badge). */
  triggerBadgeColor?: string;
}

const MENU_MAX_HEIGHT = 240;
const MENU_GAP = 4;
const MIN_USABLE_MENU_HEIGHT = 120;
/** Space kept between a custom-content popover and the viewport edge. */
const MENU_VIEWPORT_MARGIN = 8;

function SelectLabel({
  label,
  badgeColor,
  truncate = false,
}: {
  label: string;
  badgeColor?: string;
  truncate?: boolean;
}) {
  return (
    <span className={`select-trigger-label ${truncate ? "min-w-0" : ""}`}>
      {badgeColor && (
        <span className="select-opt-badge" style={{ backgroundColor: badgeColor }} aria-hidden />
      )}
      <span className={truncate ? "truncate" : "whitespace-nowrap"}>{label}</span>
    </span>
  );
}

export function CardSelect({
  value,
  onChange,
  options,
  placeholder = "Select…",
  disabled = false,
  className = "",
  compact = false,
  accentColor,
  triggerStyle,
  menuMaxHeight = MENU_MAX_HEIGHT,
  forceMenu = false,
  fitContent = false,
  alignMenu = "left",
  menuHeader,
  menuFooter,
  menuContent,
  menuContentWidth,
  menuBeside,
  onOpenChange,
  onOptionMouseEnter,
  onOptionMouseLeave,
  onTriggerMouseEnter,
  onTriggerMouseLeave,
  triggerMaxWidth,
  menuMaxWidth,
  menuWidth = "trigger",
  triggerBadgeColor,
}: CardSelectProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [openUpward, setOpenUpward] = useState(false);
  const [menuPos, setMenuPos] = useState<{
    left: number;
    top: number;
    transform?: string;
    triggerWidth?: number;
  } | null>(null);
  const [menuHeight, setMenuHeight] = useState(menuMaxHeight);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const selected = options.find((o) => o.value === value);
  const resolvedMenuWidth = menuWidth === "content" || fitContent ? "content" : "trigger";

  const setOpen = (open: boolean) => {
    setIsOpen(open);
    onOpenChange?.(open);
  };

  /** A custom-content popover (the material picker): placed by its measured height instead of a guessed one. */
  const panelWidth = menuContent && menuContentWidth !== undefined ? menuContentWidth : undefined;
  const hasMenu = menuPos !== null;

  const placePanel = useCallback(() => {
    const trigger = triggerRef.current;
    const menu = menuRef.current;
    if (!trigger || !menu || panelWidth === undefined) return;
    const rect = trigger.getBoundingClientRect();
    const vh = window.innerHeight;
    const vw = window.innerWidth;
    const besideRect = menuBeside?.()?.getBoundingClientRect();
    if (besideRect) {
      const sideWidth = Math.min(panelWidth, vw - 2 * MENU_VIEWPORT_MARGIN);
      const beside = computeSideMenuPlacement({
        anchorLeft: besideRect.left,
        anchorRight: besideRect.right,
        triggerBottom: rect.bottom,
        menuWidth: sideWidth,
        menuHeight: menu.getBoundingClientRect().height,
        maxHeight: menuMaxHeight,
        viewportWidth: vw,
        viewportHeight: vh,
        gap: MENU_GAP,
        margin: MENU_VIEWPORT_MARGIN,
      });
      if (beside) {
        setOpenUpward(false);
        setMenuHeight(beside.maxHeight);
        setMenuPos((prev) =>
          prev && prev.top === beside.top && prev.left === beside.left && prev.triggerWidth === sideWidth
            ? prev
            : { left: beside.left, top: beside.top, triggerWidth: sideWidth },
        );
        return;
      }
    }
    const placement = computeMenuPlacement({
      triggerTop: rect.top,
      triggerBottom: rect.bottom,
      menuHeight: menu.getBoundingClientRect().height,
      maxHeight: menuMaxHeight,
      viewportHeight: vh,
      gap: MENU_GAP,
      margin: MENU_VIEWPORT_MARGIN,
    });
    const width = Math.min(panelWidth, vw - 2 * MENU_VIEWPORT_MARGIN);
    const wantedLeft = alignMenu === "right" ? rect.right - width : rect.left;
    const left = Math.max(MENU_VIEWPORT_MARGIN, Math.min(wantedLeft, vw - width - MENU_VIEWPORT_MARGIN));
    setOpenUpward(placement.side === "above");
    setMenuHeight(placement.maxHeight);
    setMenuPos((prev) =>
      prev && prev.top === placement.top && prev.left === left && prev.triggerWidth === width
        ? prev
        : { left, top: placement.top, triggerWidth: width },
    );
  }, [panelWidth, menuMaxHeight, alignMenu, menuBeside]);

  // Place before the first paint, then follow the window and the menu's own height (search filtering, a detail opening).
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!isOpen || !hasMenu || panelWidth === undefined || !menu) return;
    placePanel();
    const observer = new ResizeObserver(placePanel);
    observer.observe(menu);
    window.addEventListener("resize", placePanel);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", placePanel);
    };
  }, [isOpen, hasMenu, panelWidth, placePanel]);

  useEffect(() => {
    if (!isOpen) return;
    const insideMenu = (node: Node | null) => !!menuRef.current?.contains(node);
    const onDown = (e: MouseEvent) => {
      if (insideMenu(e.target as Node)) return;
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onScroll = (e: Event) => {
      if (insideMenu(e.target as Node)) return;
      setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("scroll", onScroll, true);
    // A custom-content popover repositions on resize (placePanel); the others close.
    if (panelWidth === undefined) window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", onScroll);
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const handleTriggerClick = () => {
    if (disabled) return;
    if (!isOpen && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const spaceBelow = vh - rect.bottom - MENU_GAP;
      const spaceAbove = rect.top - MENU_GAP;
      const wantsUpward = spaceBelow < MIN_USABLE_MENU_HEIGHT && spaceAbove > spaceBelow;
      const height = wantsUpward
        ? Math.min(menuMaxHeight, spaceAbove)
        : Math.min(menuMaxHeight, Math.max(spaceBelow, MIN_USABLE_MENU_HEIGHT));
      const top = wantsUpward
        ? Math.max(4, rect.top - height - MENU_GAP)
        : rect.bottom + MENU_GAP;

      setOpenUpward(wantsUpward);
      setMenuHeight(height);

      if (panelWidth !== undefined) {
        // First guess below the trigger at the full cap; the layout effect measures and places it before paint.
        const width = Math.min(panelWidth, vw - 2 * MENU_VIEWPORT_MARGIN);
        const wantedLeft = alignMenu === "right" ? rect.right - width : rect.left;
        setOpenUpward(false);
        setMenuHeight(Math.min(menuMaxHeight, vh - 2 * MENU_VIEWPORT_MARGIN));
        setMenuPos({
          left: Math.max(MENU_VIEWPORT_MARGIN, Math.min(wantedLeft, vw - width - MENU_VIEWPORT_MARGIN)),
          top: rect.bottom + MENU_GAP,
          triggerWidth: width,
        });
      } else if (alignMenu === "right") {
        setMenuPos({
          left: rect.right,
          top,
          transform: "translateX(-100%)",
          triggerWidth: rect.width,
        });
      } else {
        setMenuPos({
          left: Math.min(rect.left, vw - 8),
          top,
          triggerWidth: rect.width,
        });
      }
    }
    setOpen(!isOpen);
  };

  if (!forceMenu && options.length <= CARD_SELECT_INLINE_MAX_OPTIONS) {
    return (
      <TextSelect
        value={value}
        onChange={onChange}
        options={options}
        disabled={disabled}
        className={className}
        compact={compact}
        accentColor={accentColor}
      />
    );
  }

  const rootClass = [
    "select",
    fitContent ? "fit-content" : "",
    fitContent && alignMenu === "right" ? "fit-content-right" : "",
    className,
  ].filter(Boolean).join(" ");

  const triggerClass = [
    "select-trigger",
    isOpen ? "open" : "",
    compact ? "compact" : "",
    fitContent ? "fit-content" : "",
  ].filter(Boolean).join(" ");

  const resolvedTriggerBadge = triggerBadgeColor ?? selected?.badgeColor;
  const displayLabel = selected ? selected.label : placeholder;

  const mergedTriggerStyle: CSSProperties = {
    ...triggerStyle,
    ...(triggerMaxWidth !== undefined ? { maxWidth: triggerMaxWidth } : {}),
  };

  const menuStyle: CSSProperties = {
    position: "fixed",
    left: menuPos?.left,
    top: menuPos?.top,
    transform: menuPos?.transform,
    // A custom-content popover lays its content out as a column so a flexible part can shrink inside the capped height.
    ...(panelWidth !== undefined ? { display: "flex", flexDirection: "column" as const } : {}),
    width: menuContent || resolvedMenuWidth !== "content" ? menuPos?.triggerWidth : "max-content",
    minWidth: !menuContent && resolvedMenuWidth === "content" ? menuPos?.triggerWidth : undefined,
    maxWidth: menuMaxWidth,
    maxHeight: `${menuHeight}px`,
    overflowY: "auto",
    zIndex: 99999,
  };

  return (
    <div ref={rootRef} className={rootClass}>
      <HoverTip label={selected?.title ?? displayLabel}>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-expanded={isOpen}
          aria-haspopup="listbox"
          disabled={disabled}
          onClick={handleTriggerClick}
          onMouseEnter={onTriggerMouseEnter}
          onMouseLeave={onTriggerMouseLeave}
          className={triggerClass}
          style={mergedTriggerStyle}
        >
          <SelectLabel
            label={displayLabel}
            badgeColor={resolvedTriggerBadge}
            truncate={!!triggerMaxWidth || !fitContent}
          />
          <svg
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            aria-hidden="true"
          >
            <path d="M6 9l6 6 6-6" />
          </svg>
        </button>
      </HoverTip>

      {isOpen && menuPos &&
        createPortal(
          <div
            ref={menuRef}
            role="listbox"
            className={`select-menu open ${openUpward ? "upward" : ""} ${compact ? "compact" : ""} ${menuContent ? "select-menu--panel" : ""}`}
            style={menuStyle}
          >
            {menuContent?.(() => setOpen(false))}
            {!menuContent && menuHeader && (
              <div className="p-1 border-b border-secondary-light mb-0.5" onClick={(e) => e.stopPropagation()}>
                {menuHeader}
              </div>
            )}
            {!menuContent && options.map((opt) => {
              const active = opt.value === value;
              const hasBadge = !!opt.badgeColor;
              return (
                <HoverTip key={opt.value} label={opt.title ?? opt.label}>
                  <div
                    role="option"
                    aria-selected={active}
                    className={[
                      "select-opt",
                      active ? "active" : "",
                      compact ? "compact" : "",
                      hasBadge ? "has-badge" : "",
                      opt.disabled ? "opacity-40 cursor-not-allowed" : "",
                    ].filter(Boolean).join(" ")}
                    style={opt.style}
                    onMouseEnter={(e) => onOptionMouseEnter?.(opt, e)}
                    onMouseLeave={onOptionMouseLeave}
                    onClick={() => {
                      if (opt.disabled) return;
                      onChange(opt.value);
                      setOpen(false);
                    }}
                  >
                    <SelectLabel label={opt.label} badgeColor={opt.badgeColor} truncate />
                  </div>
                </HoverTip>
              );
            })}
            {!menuContent && menuFooter && (
              <div
                className="sticky -bottom-1 -mx-1 -mb-1 mt-0.5 px-1 pb-1 pt-0.5 border-t border-secondary-light"
                style={{ background: "var(--color-surface-2)" }}
                onClick={(e) => e.stopPropagation()}
              >
                {menuFooter(() => setOpen(false))}
              </div>
            )}
          </div>,
          document.body
        )}
    </div>
  );
}
