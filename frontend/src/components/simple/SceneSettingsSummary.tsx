'use client';

/** Collapsible recap of a scenario scene's settings (prompt, where, duration, speech, people, models, point of view). */

import { useMemo, type ReactNode } from 'react';
import { useAnalysisStore, useAudioControlsStore, useReceiversStore, useSceneWorkflowStore } from '@/store';
import { SettingsSummary } from '@/components/ui/SettingsSummary';
import { getSceneSettingsRows } from '@/utils/sceneWorkflow';

export interface SceneSettingsSummaryProps {
  /** Usage (scenario) card index of the scene. */
  usageIndex: number;
  /** Short facts after the title, in its size ("57 sounds · 0:36"). */
  meta?: ReactNode;
  /** Control at the end of the title line (the scene panel's "+ Add sound"). */
  trailing?: ReactNode;
}

/**
 * SceneSettingsSummary Component
 *
 * Collapsible, theme-aware "Scene settings" recap of a scenario scene (prompt,
 * duration, speech, people, models…). A non-scenario scene has no rows: it renders nothing, or only `meta` and
 * `trailing` when given.
 *
 * Usage:
 * ```tsx
 * <SceneSettingsSummary usageIndex={scene.usageIndex} />
 * ```
 */
export function SceneSettingsSummary({ usageIndex, meta, trailing }: SceneSettingsSummaryProps) {
  const config = useAnalysisStore((s) => s.analysisConfigs[usageIndex]);
  const run = useSceneWorkflowStore((s) => s.runs[usageIndex]);
  const ttsLanguage = useAudioControlsStore((s) => s.ttsLanguage);
  const receivers = useReceiversStore((s) => s.receivers);

  const rows = useMemo(
    () => (config?.type === 'scenario' ? getSceneSettingsRows(config, run, ttsLanguage, receivers) : []),
    [config, run, ttsLanguage, receivers],
  );

  return <SettingsSummary tone="neutral" title="Scene settings" rows={rows} meta={meta} trailing={trailing} />;
}
