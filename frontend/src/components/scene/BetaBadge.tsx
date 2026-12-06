'use client';

/** Small "beta" tag on the bottom-bar wordmark with a hover note about unannounced reloads. */

import { HoverTip } from '@/components/ui/HoverTip';
import { BETA_BADGE } from '@/utils/constants';

/**
 * Small "beta" superscript on the bottom-bar wordmark. Hover or keyboard focus
 * opens a hover tip above it saying the app may reload without warning
 * (deploys land often).
 *
 * Usage:
 * ```tsx
 * <span className="scene-bottom-bar__brand">Sound is blue</span>
 * <BetaBadge />
 * ```
 */
export function BetaBadge() {
  return (
    <span className="bar-beta">
      <HoverTip label={BETA_BADGE.TITLE} note={BETA_BADGE.MESSAGE}>
        <span className="bar-beta__tag" tabIndex={0}>
          {BETA_BADGE.LABEL}
        </span>
      </HoverTip>
    </span>
  );
}
