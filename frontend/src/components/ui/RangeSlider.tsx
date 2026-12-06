"use client";

/** Labelled horizontal range slider with an editable value field, double-click reset and batched-undo hooks. */

import { useRef, useState } from "react";
import type { CSSProperties } from "react";
import { NumberField } from "./NumberField";
import { ModifiedMark } from "./ModifiedMark";
import { HelpText } from "./HelpText";
import { HoverTip, OptionalHoverTip } from "./HoverTip";
import type { HoverHelp } from "@/types/help";
import { decimalsFromStep, estimateFieldWidthCh } from "./numberFieldSizing";

interface RangeSliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
  /** Called once on pointer-release with the final value. Provide this to get batched undo. */
  onChangeCommitted?: (value: number) => void;
  /** Called on pointer-down — use with useBatchedSlider to pause temporal recording. */
  onDragStart?: () => void;
  minLabel?: string;
  maxLabel?: string;
  /** Used to render the double-click-reset tooltip. Defaults to `${value}${unit ? ' ' + unit : ''}`. */
  formatValue?: (value: number) => string;
  /** Unit suffix rendered next to the editable value, in lighter/smaller text (e.g. "m", "dB", "s"). */
  unit?: string;
  /** Decimal places shown/edited in the value field. Defaults to the decimal count of `step`. */
  precision?: number;
  className?: string;
  showLabels?: boolean;
  hoverText?: string;
  /** Help card opened by hovering the label (the control's doc entry). */
  help?: HoverHelp;
  disabled?: boolean;
  /** Fill/thumb accent color. Defaults to `var(--color-primary)`. */
  color?: string;
  /** When true, recolors labels/field/unit for legibility on a solid-blue generated card. */
  onBlueBackground?: boolean;
  /** Default value to reset to on double-click. If omitted, double-click reset is disabled. */
  defaultValue?: number;
  /**
   * Suggested or limit values drawn as a yellow half-disc behind the track, with a small label at its top right.
   * Used to flag the exact points where a value would clip / mute (e.g. IR gain).
   */
  markers?: Array<{ value: number; label: string }>;
  /**
   * A part of the track shaded in the error tone, in slider values (e.g. the settings whose grid
   * does not fit the GPU). The ends of the range reach the track's ends.
   */
  shadedRange?: { from: number; to: number };
  /** Tooltip on the slider track itself; replaces the default double-click-reset hint. */
  sliderTitle?: string;
  /** Flags the label with a "*" — value changed since the card was generated. */
  modified?: boolean;
  /**
   * Makes the max label (shown with `showLabels`) double-clickable to type a new maximum.
   * Receives the committed number; the caller owns the max and any rounding/clamping.
   */
  onMaxChange?: (max: number) => void;
}

/** Floor width for the slider track itself — below this it wraps to its own line instead of shrinking further. */
const MIN_SLIDER_WIDTH_PX = 60;

/**
 * RangeSlider Component
 * * Reusable range slider — label, an always-editable value field on the left of the
 * slider (same line), a filled track matching the vertical fader's look, and optional
 * min/max labels below. Used throughout the sidebar for volume/interval/simulation
 * parameter controls.
 * * Features:
 * - Label + editable value field (NumberField) + slider, all on one line —
 * number on the left, unit on the right (lighter/smaller text) of the value field
 * - Filled track (min → value colored, value → max muted), like VerticalVolumeSlider
 * - Min/max labels below slider (defaults to numeric min/max if not provided)
 * - Optional hover text tooltip
 * - Double-click on the slider to reset to a default value
 * * Usage:
 * ```tsx
 * <RangeSlider
 * label="Base Level"
 * value={volume}
 * min={-60}
 * max={0}
 * step={1}
 * unit="dBFS"
 * onChange={setVolume}
 * defaultValue={-18}
 * hoverText="Adjusts the master volume output" // Optional
 * />
 * ```
 */
export function RangeSlider({
  label,
  value,
  min,
  max,
  step,
  onChange,
  onChangeCommitted,
  onDragStart,
  minLabel,
  maxLabel,
  formatValue,
  unit,
  precision,
  className = "",
  showLabels = false,
  hoverText,
  help,
  disabled = false,
  color,
  onBlueBackground = false,
  defaultValue,
  markers,
  shadedRange,
  modified = false,
  sliderTitle,
  onMaxChange,
}: RangeSliderProps) {
  const resolvedPrecision = precision ?? decimalsFromStep(step);
  const resolvedFormatValue =
    formatValue ?? ((v: number) => (unit ? `${v.toFixed(resolvedPrecision)} ${unit}` : v.toFixed(resolvedPrecision)));

  const clamp = (v: number) => Math.min(max, Math.max(min, v));

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    onChange(parseFloat(e.target.value));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLInputElement>) => {
    if (onChangeCommitted) {
      onChangeCommitted(parseFloat((e.currentTarget as HTMLInputElement).value));
    }
  };

  const handleDoubleClick = () => {
    if (disabled || defaultValue === undefined) return;
    onChange(defaultValue);
    onChangeCommitted?.(defaultValue);
  };

  const handleFieldChange = (v: number) => {
    onChange(clamp(v));
  };

  const handleFieldCommit = (v: number | null) => {
    if (v === null) return;
    const clamped = clamp(v);
    onChange(clamped);
    onChangeCommitted?.(clamped);
  };

  // Classes, not inline colours: `.card-generated .text-secondary-hover` remaps the grey on a generated
  // card (an inline style would beat it); `onBlueBackground` covers blue surfaces outside such a card.
  const mutedTextClass = onBlueBackground ? "text-on-blue-muted" : "text-secondary-hover";

  const fieldWidthCh = estimateFieldWidthCh(min, max, resolvedPrecision);
  const fillPercent = max > min ? Math.min(100, Math.max(0, ((value - min) / (max - min)) * 100)) : 0;
  const sliderStyle = {
    // --section-accent: a card section's colour (e.g. the selected part of the hybrid card)
    "--slider-color": color ?? (onBlueBackground ? "var(--color-on-blue)" : "var(--section-accent, var(--color-primary))"),
    "--slider-fill": `${fillPercent}%`,
  } as CSSProperties;

  const valueField = (
    <OptionalHoverTip label={hoverText}>
      <span className="inline-flex items-baseline gap-1 shrink-0">
        <NumberField
          value={value}
          precision={resolvedPrecision}
          onChange={handleFieldChange}
          onCommit={handleFieldCommit}
          disabled={disabled}
          onBlueBackground={onBlueBackground}
          size="fit" // exception: the value box of a slider row hugs its digits
          containerStyle={{ width: `${fieldWidthCh}ch` }}
          className="!text-xs"
        />
        {unit && (
          <span
            className={`text-[10px] whitespace-nowrap ${mutedTextClass}`}
          >
            {unit}
          </span>
        )}
      </span>
    </OptionalHoverTip>
  );

  // One hover tip per zone (label, track, value): nested tips would open together.
  const sliderTip = sliderTitle ?? (defaultValue !== undefined ? `Double-click to reset (${resolvedFormatValue(defaultValue)})` : hoverText);

  // Determine display labels: use provided prop, or fallback to the numeric value
  const displayMin = minLabel ?? min.toString();
  const displayMax = maxLabel ?? max.toString();

  const markerPercent = (v: number): number => {
    if (max <= min) return 0;
    const clamped = Math.min(max, Math.max(min, v));
    return Math.min(100, Math.max(0, ((clamped - min) / (max - min)) * 100));
  };

  // A native range thumb's centre travels from thumb/2 to width − thumb/2, not 0 → 100%,
  // so markers are mapped onto that inset span to line up with the thumb at the same value.
  const markerLeft = (v: number): string =>
    `calc(var(--slider-thumb-size) / 2 + (100% - var(--slider-thumb-size)) * ${markerPercent(v) / 100})`;

  // A shaded range starts / ends at the track's own ends when it reaches the slider's min / max.
  const shadeEdge = (v: number): string => (v <= min ? '0px' : v >= max ? '100%' : markerLeft(v));
  const shade = shadedRange && shadedRange.to > shadedRange.from
    ? { left: shadeEdge(shadedRange.from), right: shadeEdge(shadedRange.to) }
    : null;

  return (
    <div
      className={`${className}`}
    >
      {/*
        Label + editable value (left) + slider, on one line when there's room.
        The value+slider group is its own flex item with a real min-content width
        (the slider has a floor of MIN_SLIDER_WIDTH_PX), so on narrow containers
        flex-wrap drops the whole group to a full-width second line instead of
        squashing the slider down to something undraggable.
      */}
      <div className="flex flex-wrap items-center gap-1">
        <span
          className={`text-xxs whitespace-nowrap shrink-0 ${mutedTextClass}`}
        >
          {help || !hoverText ? (
            <HelpText help={help}>{label}</HelpText>
          ) : (
            <HoverTip label={hoverText}><span>{label}</span></HoverTip>
          )}
          {modified && <ModifiedMark />}
        </span>
        <div className="flex items-center gap-1 flex-1">
          <div
            className="flex-1"
            style={{ minWidth: `${MIN_SLIDER_WIDTH_PX}px` }}
          >
            <div className="relative isolate">
              <OptionalHoverTip label={sliderTip}>
                <input
                  type="range"
                  min={min}
                  max={max}
                  step={step}
                  value={value}
                  onChange={handleChange}
                  onPointerDown={() => onDragStart?.()}
                  onPointerUp={handlePointerUp}
                  onDoubleClick={handleDoubleClick}
                  disabled={disabled}
                  className={`c-slider w-full ${disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"}`}
                  style={sliderStyle}
                />
              </OptionalHoverTip>
              {shade && (
                <span
                  aria-hidden
                  className="absolute top-1/2 h-[5px] -translate-y-1/2 rounded-full pointer-events-none"
                  style={{
                    left: shade.left,
                    width: `calc(${shade.right} - ${shade.left})`,
                    backgroundColor: 'color-mix(in srgb, var(--color-error) 45%, transparent)',
                  }}
                />
              )}
              {markers?.map((m, i) => (
                <span key={`marker-${i}`} aria-hidden className="sun-marker c-slider-marker" style={{ left: markerLeft(m.value) }}>
                  <span className="sun-marker__label">{m.label}</span>
                </span>
              ))}
            </div>
          </div>
          {valueField}          
        </div>
      </div>

      {/* Min/Max Labels */}
      {showLabels && (
        <div
          className={`flex justify-between text-xs mt-0.5 ${mutedTextClass}`}
        >
          <span>{displayMin}</span>
          {onMaxChange && !disabled ? (
            <EditableMaxLabel
              label={displayMax}
              max={max}
              precision={resolvedPrecision}
              onCommit={onMaxChange}
              onBlueBackground={onBlueBackground}
            />
          ) : (
            <span>{displayMax}</span>
          )}
        </div>
      )}
    </div>
  );
}

interface EditableMaxLabelProps {
  label: string;
  max: number;
  precision: number;
  onCommit: (max: number) => void;
  onBlueBackground: boolean;
}

/** Max label that turns into a NumberField on double-click; Enter/blur commits, Escape cancels. */
function EditableMaxLabel({ label, max, precision, onCommit, onBlueBackground }: EditableMaxLabelProps) {
  const [isEditing, setIsEditing] = useState(false);
  const cancelledRef = useRef(false);

  if (!isEditing) {
    return (
      <HoverTip label="Double-click to edit maximum">
        <span
          className="cursor-text"
          onDoubleClick={() => {
            cancelledRef.current = false;
            setIsEditing(true);
          }}
        >
          {label}
        </span>
      </HoverTip>
    );
  }

  return (
    <NumberField
      value={max}
      precision={precision}
      autoFocus
      onBlueBackground={onBlueBackground}
      size="fit" // exception: replaces the max label in place, so it hugs its digits
      containerStyle={{ width: `${estimateFieldWidthCh(0, max * 10, precision)}ch` }}
      className="!text-xs"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          cancelledRef.current = true;
          (e.target as HTMLInputElement).blur();
        }
      }}
      onCommit={(v) => {
        setIsEditing(false);
        if (cancelledRef.current || v === null || !Number.isFinite(v)) return;
        onCommit(v);
      }}
    />
  );
}
