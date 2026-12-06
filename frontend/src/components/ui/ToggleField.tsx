"use client";

/** Toggle-switch field with a label and optional badge, used in card settings. */

import type { ReactNode } from "react";
import { Badge } from "@/components/ui/Badge";
import { ModifiedMark } from "@/components/ui/ModifiedMark";
import { HelpText } from "@/components/ui/HelpText";
import type { HoverHelp } from "@/types/help";

export interface ToggleFieldProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  label: string;
  /** Optional metadata chip shown beside the label; tints primary when checked. */
  badge?: ReactNode;
  disabled?: boolean;
  className?: string;
  /** Recessed badge styling when rendered on a solid-blue generated card. */
  onBlueBackground?: boolean;
  /** Flags the label with a "*" — value changed since the card was generated. */
  modified?: boolean;
  /** Help card opened by hovering the label (the control's doc entry). */
  help?: HoverHelp;
  /** Colour of the switch and the label when checked (a card section's colour); default primary. Ignored on blue. */
  color?: string;
}

/**
 * ToggleField Component
 *
 * Toggle-switch alternative to CheckboxField: label (and optional badge) on the
 * left, switch on the right. Checked state tints label and badge with primary
 * tokens; switch track uses `--color-primary`. Theme-aware via globals.css
 * `.toggle-row` / `.toggle-switch` rules (light + dark + `.card-generated`).
 *
 * Usage:
 * ```tsx
 * <ToggleField
 *   checked={isEnabled}
 *   onChange={setIsEnabled}
 *   label="Enable this feature"
 *   badge="Beta"
 * />
 * ```
 */
export function ToggleField({
  checked,
  onChange,
  label,
  badge,
  disabled = false,
  className = "",
  onBlueBackground = false,
  modified = false,
  help,
  color,
}: ToggleFieldProps) {
  // On the blue card the switch is the accent yellow (`.card-generated .toggle-switch`); a section colour would be blue on blue.
  const tint = checked && color && !onBlueBackground ? color : undefined;
  return (
    <label
      className={`toggle-row ${checked ? "checked" : ""} ${className}`}
      style={{ opacity: disabled ? 0.6 : 1, cursor: disabled ? "not-allowed" : "pointer" }}
      onClick={(e) => {
        if (disabled) return;
        e.preventDefault();
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      <span className="toggle-row__content">
        <span className="toggle-row__label" style={tint ? { color: tint } : undefined}><HelpText help={help}>{label}</HelpText>{modified && <ModifiedMark />}</span>
        {badge != null && badge !== "" && (
          <Badge
            variant={checked ? "primary" : "neutral"}
            onBlueBackground={onBlueBackground}
          >
            {badge}
          </Badge>
        )}
      </span>
      <span
        aria-hidden
        role="switch"
        aria-checked={checked}
        className={`toggle-switch ${checked ? "checked" : ""}`}
        style={tint ? { background: tint, borderColor: tint } : undefined}
      />
    </label>
  );
}
