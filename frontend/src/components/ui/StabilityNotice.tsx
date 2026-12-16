'use client';

/**
 * "Powered by Stability AI" with a link to the licence notice (`public/assets/licenses/NOTICE.txt`), required where
 * Stable Audio makes the sounds and shown on the docs index. A plain link: it loads nothing else.
 *
 * Usage:
 * ```tsx
 * {audioModel === AUDIO_MODEL_SA3 && <StabilityNotice />}
 * ```
 */

import { STABILITY_NOTICE } from '@/utils/constants';

export interface StabilityNoticeProps {
  className?: string;
}

export function StabilityNotice({ className = '' }: StabilityNoticeProps) {
  return (
    <p className={`m-0 text-[10px] text-secondary-hover ${className}`}>
      {STABILITY_NOTICE.TEXT}
      {' · '}
      <a className="underline" href={STABILITY_NOTICE.LICENSE_URL} target="_blank" rel="noopener noreferrer">
        {STABILITY_NOTICE.LICENSE_LABEL}
      </a>
    </p>
  );
}
