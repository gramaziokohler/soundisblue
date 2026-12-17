/**
 * The step each simulation card shows (Setup → Check → Run → Results) and the generation
 * signature each run started with. Both are transient, per config id: a refresh opens every
 * card on its default step (lib/acoustics/simulation-steps.ts).
 */

'use client';

import { useCallback, useState } from 'react';
import { getGenerationSignature } from '@/utils/generationSignature';
import type { SimulationConfig, SimulationStep } from '@/types/acoustics';

export interface SimulationCardSteps {
  /** The step the user picked last, by config id. */
  steps: Readonly<Record<string, SimulationStep>>;
  setStep: (configId: string, step: SimulationStep) => void;
  /** A run starts: remember its inputs and show the Run step. */
  markRunStarted: (config: SimulationConfig) => void;
  /** The settings, materials or positions changed since the card's run started. */
  changedSinceStart: (config: SimulationConfig) => boolean;
  /** A generated card open on Setup or Check: its settings are being edited. */
  isEditing: (config: SimulationConfig) => boolean;
}

/**
 * Usage:
 * ```ts
 * const { steps, setStep, markRunStarted } = useSimulationCardSteps();
 * ```
 */
export function useSimulationCardSteps(): SimulationCardSteps {
  const [steps, setSteps] = useState<Record<string, SimulationStep>>({});
  const [runSignatures, setRunSignatures] = useState<Record<string, string | null>>({});

  const setStep = useCallback((configId: string, step: SimulationStep) => {
    setSteps((cur) => (cur[configId] === step ? cur : { ...cur, [configId]: step }));
  }, []);

  const markRunStarted = useCallback((config: SimulationConfig) => {
    setRunSignatures((cur) => ({ ...cur, [config.id]: getGenerationSignature(config) }));
    setStep(config.id, 'run');
  }, [setStep]);

  const changedSinceStart = useCallback((config: SimulationConfig) => {
    const started = runSignatures[config.id];
    return started !== undefined && getGenerationSignature(config) !== started;
  }, [runSignatures]);

  const isEditing = useCallback((config: SimulationConfig) => {
    const step = steps[config.id];
    return config.state === 'completed' && (step === 'setup' || step === 'check');
  }, [steps]);

  return { steps, setStep, markRunStarted, changedSinceStart, isEditing };
}
