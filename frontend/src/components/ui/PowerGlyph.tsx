"use client";

/** Icon of a bubble / panel power button: the power symbol, or an eye for "show / hide this scene". */

import { Eye, EyeOff, Power } from "lucide-react";
import { SIMPLE_MODE } from "@/utils/constants";

/** `power` = on / off switch (simulations, listeners); `eye` = shown / hidden (scenes). */
export type PowerIconKind = "power" | "eye";

export interface PowerGlyphProps {
  kind: PowerIconKind;
  /** Current state: an eye is open when on, struck through when off. */
  on: boolean;
}

/**
 * PowerGlyph Component
 *
 * Usage:
 * ```tsx
 * <PowerGlyph kind="eye" on={powered} />
 * ```
 */
export function PowerGlyph({ kind, on }: PowerGlyphProps) {
  const Icon = kind === "eye" ? (on ? Eye : EyeOff) : Power;
  return <Icon size={SIMPLE_MODE.POWER_ICON_SIZE} strokeWidth={2.4} aria-hidden="true" />;
}
