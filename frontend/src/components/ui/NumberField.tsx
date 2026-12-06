"use client";

/**
 * NumberField Component
 *
 * Monospace numeric field styled to match the card design system (`.text-input`
 * in the Reference). Centered, mono font, dark field background with a subtle
 * border that highlights on focus. Composes the shared `.xyz-input` look so any
 * x/y/z position widget or numeric input reads consistently. Every field has the same width
 * (`--number-field-width`) unless the caller names an exception with `size`.
 *
 * - Values are **truncated to 2 decimals** on display (live text while editing).
 * - An optional `prefix` renders the axis letter (X / Y / Z) inside the field.
 * - `onCommit` fires on blur / Enter with the parsed number (or `null` when the
 *   field was cleared) — used by commit-style inputs like the scattering
 *   coefficient, which only write to the store on commit.
 *
 * Usage:
 * ```tsx
 * <NumberField value={x} prefix="X" onChange={(v) => setPos([v, y, z])} />
 * <NumberField value={scatter} onCommit={(v) => assignScattering(v)} placeholder="mix" />
 * ```
 */
import { useEffect, useState } from "react";
import type { CSSProperties, InputHTMLAttributes } from "react";
import { HoverTip } from "@/components/ui/HoverTip";

export interface NumberFieldProps
  extends Omit<InputHTMLAttributes<HTMLInputElement>, "type" | "size" | "onChange" | "onBlur" | "onKeyDown" | "value"> {
  /** Current numeric value; `null` renders empty (placeholder). */
  value: number | null;
  /** Live callback with the parsed number. Not fired on NaN input. */
  onChange?: (value: number) => void;
  /** Commit callback on blur / Enter — parsed number or `null` when cleared. */
  onCommit?: (value: number | null) => void;
  /** Axis label rendered inside the field (X / Y / Z). */
  prefix?: string;
  /** Decimals shown when not editing. Default 2. */
  precision?: number;
  /** Keyboard handler forwarded to the input (Enter still commits). */
  onKeyDown?: InputHTMLAttributes<HTMLInputElement>["onKeyDown"];
  /** Inline style for the wrapper span. `width` and `flex` apply only with `size="fit"`. */
  containerStyle?: CSSProperties;
  /**
   * Width of the field.
   * - `standard` (default): the one app-wide size, `--number-field-width` (a sound card's x / y / z field).
   * - `fit`: exception, the caller sizes it through `containerStyle.width`, for a value box that must hug its
   *   digits (slider value, in-place editor replacing a label, field laid over a plot or a table column).
   * - `fill`: exception, 100 % of the parent (a field whose parent already owns the width).
   */
  size?: "standard" | "fit" | "fill";
  /** When true, recolors the field for legibility on a solid-blue generated card. */
  onBlueBackground?: boolean;
}

export function NumberField({
  value,
  onChange,
  onCommit,
  prefix,
  precision = 2,
  disabled,
  placeholder,
  onKeyDown,
  className = "",
  containerStyle,
  size = "standard",
  onBlueBackground = false,
  title,
  ...rest
}: NumberFieldProps) {
  // Draft holds the raw text while the user is typing. `null` = not editing.
  const [draft, setDraft] = useState<string | null>(null);
  const [isEditing, setIsEditing] = useState(false);

  // Re-sync display when the external value changes and we are not editing.
  useEffect(() => {
    if (!isEditing) setDraft(null);
  }, [value, isEditing]);

  const displayValue =
    draft !== null
      ? draft
      : value === null || !Number.isFinite(value)
        ? ""
        : value.toFixed(precision);

  const commit = () => {
    setIsEditing(false);
    const raw = draft ?? "";
    if (raw.trim() === "") {
      setDraft(null);
      onCommit?.(null);
      return;
    }
    const parsed = parseFloat(raw);
    if (Number.isNaN(parsed)) {
      setDraft(null);
      return;
    }
    setDraft(null);
    onChange?.(parsed);
    onCommit?.(parsed);
  };

  // `title` is shown as the hover tip (never as the native tooltip) and names the input for assistive tech.
  const field = (
    <span
      className={`number-field number-field--${size} relative inline-block align-middle`}
      // Only `fit` takes its width from the caller; the other sizes come from the stylesheet.
      style={{ minWidth: 0, ...containerStyle, ...(size === "fit" ? {} : { width: undefined, flex: undefined }) }}
    >
      <input
        type="number"
        aria-label={title}
        inputMode="decimal"
        value={displayValue}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => {
          setDraft(e.target.value);
          const parsed = parseFloat(e.target.value);
          if (!Number.isNaN(parsed)) onChange?.(parsed);
        }}
        onFocus={() => {
          setIsEditing(true);
          setDraft(value === null ? "" : value.toFixed(precision));
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            (e.target as HTMLInputElement).blur();
          }
          onKeyDown?.(e);
        }}
        className={`xyz-input w-full ${prefix ? "pl-4 pr-0.5 text-left" : "text-center"} ${onBlueBackground ? "on-blue" : ""} ${className} ${disabled ? "opacity-40 cursor-not-allowed" : ""}`}
        {...rest}
      />
      {prefix && (
        <span
          aria-hidden
          className={`pointer-events-none absolute left-0.5 top-1/2 -translate-y-1/2 pr-1 text-[9px] font-medium uppercase select-none ${onBlueBackground ? "text-on-blue-muted" : "text-text-3"}`}
        >
          {prefix}
        </span>
      )}
    </span>
  );
  return title ? <HoverTip label={title}>{field}</HoverTip> : field;
}
