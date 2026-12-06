"use client";

/** Row of three number fields that edit an x, y, z world position. */

import { NumberField } from "@/components/ui/NumberField";
import { OptionalHoverTip } from "@/components/ui/HoverTip";
import { estimatePrefixedNumberFieldWidth } from "@/components/ui/numberFieldSizing";

/** Matches NumberField's own default display precision. */
const POSITION_PRECISION = 2;
const POSITION_STEP = 0.1;
const POSITION_AXES = ["x", "y", "z"] as const;

export interface PositionWidgetProps {
  /** Current world position; missing axes default to 0. */
  position?: [number, number, number];
  /** Called with the full updated position when any axis changes. */
  onUpdatePosition: (pos: [number, number, number]) => void;
  /** When true, inputs are read-only (e.g. entity-linked sounds). */
  disabled?: boolean;
  /** Tooltip shown when disabled. */
  disabledTitle?: string;
  /** When true, recolors the inputs for legibility on a solid-blue generated card. */
  onBlueBackground?: boolean;
  /** Row label (default "Position"). */
  label?: string;
  /** Per-axis prefix letters (default x / y / z). */
  axisLabels?: readonly [string, string, string];
  /** Input step (default 0.1). */
  step?: number;
  /** Display decimals (default 2). */
  precision?: number;
  /**
   * `stacked` (default): label above the fields, each field as wide as its digits.
   * `inline`: label beside the fields, which share the row width (one 24 px line). The root carries
   * `position-widget-row`, so a parent grid can align the labels of several rows.
   */
  layout?: "stacked" | "inline";
}

/**
 * Shared three-value editor: x/y/z position on sound cards and single-listener
 * cards, and (with `label` / `axisLabels`) the listener's yaw/pitch/roll.
 *
 * Usage:
 * ```tsx
 * <PositionWidget
 *   position={sound.position}
 *   onUpdatePosition={(pos) => onUpdatePosition(sound.id, pos)}
 * />
 * <PositionWidget layout="inline" label="Size" axisLabels={['W', 'D', 'H']} position={size} onUpdatePosition={setSize} />
 * ```
 */
export function PositionWidget({
  position,
  onUpdatePosition,
  disabled = false,
  disabledTitle,
  onBlueBackground = false,
  label = "Position",
  axisLabels = POSITION_AXES,
  step = POSITION_STEP,
  precision = POSITION_PRECISION,
  layout = "stacked",
}: PositionWidgetProps) {
  const inline = layout === "inline";
  // Classes, not inline colours: `.card-generated` remaps text-secondary-hover to the on-blue muted tone.
  const labelColor = onBlueBackground ? "text-on-blue-muted" : "text-secondary-hover";
  return (
    <OptionalHoverTip label={disabled ? disabledTitle : undefined}>
    <div
      className={inline ? "position-widget-row card-field--row min-w-0" : "flex flex-col"}
    >
      <span className={`text-xxs ${labelColor} ${inline ? "shrink-0 whitespace-nowrap" : "card-label"}`}>
        {label}
      </span>
      <div className={inline ? "position-widget min-w-0 flex-1" : "position-widget"}>
      {axisLabels.map((axis, axisIdx) => {
        const val = position?.[axisIdx] ?? 0;
        return (
          <NumberField
            key={axis}
            prefix={axis}
            value={val}
            step={step}
            disabled={disabled}
            onBlueBackground={onBlueBackground}
            precision={precision}
            aria-label={`${label} ${axis}`}
            containerStyle={{
              // Inline rows share the width equally; stacked fields hug their digits.
              ...(inline ? { flex: "1 1 0" } : { width: estimatePrefixedNumberFieldWidth(val, precision) }),
              opacity: disabled ? 0.4 : 1,
              // `ch` on the wrapper must match the mono input font so width tracks digits.
              fontFamily: "var(--font-mono)",
              fontSize: "0.75rem",
            }}
            className="!text-xs"
            onChange={(n) => {
              const newPos: [number, number, number] = [
                position?.[0] ?? 0,
                position?.[1] ?? 0,
                position?.[2] ?? 0,
              ];
              newPos[axisIdx] = n;
              onUpdatePosition(newPos);
            }}
          />
        );
      })}
      </div>
    </div>
    </OptionalHoverTip>
  );
}
