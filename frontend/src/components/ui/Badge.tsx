"use client";

/** Small bordered metadata chip with neutral and semantic variants, optionally clickable. */

import type { ReactNode } from "react";
import { OptionalHoverTip } from "@/components/ui/HoverTip";

/**
 * Badge Component
 *
 * Small grey metada chip matching the card design system (the `.pill` in the
 * Reference). A compact, bordered, rounded pill used for formats, categories,
 * and counts. Neutral by default; semantic variants tint the pill when an
 * alerting connotation is needed.
 *
 * Usage:
 * ```tsx
 * <Badge>{category}</Badge>
 * <Badge variant="success">FOA</Badge>
 * <Badge variant="neutral" interactive onClick={...}>{count} sources</Badge>
 * ```
 */
import type { MouseEventHandler } from "react";

type BadgeVariant = "info" | "success" | "warning" | "error" | "primary" | "neutral";

export interface BadgeProps {
  variant?: BadgeVariant;
  /** `xs` = compact label, `sm` = larger pill. */
  size?: "xs" | "sm";
  children: ReactNode;
  className?: string;
  /** Optional click handler — makes the badge an interactive chip. */
  onClick?: MouseEventHandler<HTMLSpanElement>;
  /** Crowd the badge to a normal inline flow (default is inline-flex). */
  inline?: boolean;
  /** Native tooltip text. */
  title?: string;
  /** Adds a recessed dark backing and on-blue colours so the badge reads on a solid-blue generated card. */
  onBlueBackground?: boolean;
  /** Colour of a leading dot (e.g. a sound category's hue); the chip keeps its variant text and border. */
  dotColor?: string;
}

const VARIANT_CLASSES: Record<BadgeVariant, string> = {
  info: "border-primary/40 text-blue-text",
  success: "border-success/40 text-success",
  warning: "border-warning/40 text-warning",
  error: "border-error/40 text-error",
  primary: "border-primary/80 text-primary",
  neutral: "border-border-strong text-secondary-hover",
};

/** Variants on the blue generated card: accent or white text and borders (blue/grey borders vanish on blue). */
const ON_BLUE_VARIANT_CLASSES: Record<BadgeVariant, string> = {
  info: "border-accent text-accent",
  success: "border-success text-on-blue",
  warning: "border-accent text-accent",
  error: "border-error text-on-blue",
  primary: "border-on-blue text-on-blue",
  neutral: "border-on-blue-faint text-on-blue-muted",
};

const SIZE_CLASSES = {
  xs: "text-[9px] px-1.5 h-[var(--chip-height)] rounded-full",
  sm: "text-[10px] px-2 h-[var(--chip-height)] rounded-full",
};

export function Badge({
  variant = "neutral",
  size = "xs",
  children,
  className = "",
  onClick,
  inline = false,
  title,
  onBlueBackground = false,
  dotColor,
}: BadgeProps) {
  return (
    <OptionalHoverTip label={title}>
      <span
        onClick={onClick}
        style={onBlueBackground ? { backgroundColor: 'var(--color-blue-chip-bg)' } : undefined}
        className={`font-medium flex-shrink-0 whitespace-nowrap ${inline ? "inline" : "inline-flex items-center"} border ${SIZE_CLASSES[size]} ${(onBlueBackground ? ON_BLUE_VARIANT_CLASSES : VARIANT_CLASSES)[variant]} ${onClick ? "cursor-pointer transition-colors" : ""} ${className}`}
      >
        {dotColor && <i aria-hidden="true" className="category-dot mr-1" style={{ backgroundColor: dotColor }} />}
        {children}
      </span>
    </OptionalHoverTip>
  );
}
