'use client';

/** One-line invitation on the empty Home stage whose link opens the load-model dialog. */

import type { CSSProperties } from 'react';
import { StorageUsageLine } from '@/components/scene/StorageUsageLine';
import { PlanLockButton } from '@/components/ui/PlanLock';
import { usePlan } from '@/hooks/usePlan';
import { requireAccount } from '@/lib/auth/requireAccount';
import { useUIStore } from '@/store';

export interface HomeUploadPromptProps {
  style?: CSSProperties;
}

/**
 * HomeUploadPrompt Component
 *
 * One-line invitation on the empty Home stage: "Upload a 3D model or start
 * below". "Upload" opens the load-model dialog (Speckle browser + file upload).
 * Sits above the Home new-scene panel (Simple mode) or alone above the bottom
 * bar (Expert mode). The line below it says how much model storage is used.
 *
 * Usage:
 * ```tsx
 * <HomeUploadPrompt />
 * ```
 */
export function HomeUploadPrompt({ style }: HomeUploadPromptProps) {
  const { canImport } = usePlan();
  if (!canImport) {
    // A free account starts from the virtual room: the upload stays visible, locked.
    return (
      <div className="home-prompt" style={style}>
        <PlanLockButton variant="inline" label="Load a 3D model" feature="import" /> Start a scene below
      </div>
    );
  }
  return (
    <div className="home-prompt" style={style}>
      <button
        type="button"
        className="home-prompt__link"
        onClick={() => { if (requireAccount()) useUIStore.getState().setShowLoadModelPanel(true); }}
      >
        Load
      </button>{' '}
      a 3D model or start below
      <StorageUsageLine />
    </div>
  );
}
