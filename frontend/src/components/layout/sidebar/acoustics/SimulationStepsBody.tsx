/**
 * SimulationStepsBody — the body of a simulation card (ray-tracing, wave-based, hybrid): the step
 * bar, then the shown step's body.
 *
 * - Setup: the card's settings (`renderSetup`).
 * - Check: the geometry check (`check`) in place of the settings.
 * - Run: the run's progress (`runStep`); on a new card in place of the settings, on a generated
 *   card above its results.
 * - Results: the results, with "Re-run simulation" when the settings changed since the run.
 *
 * `renderSetup` always renders (SimulationSetupContent): its headless material section stays
 * mounted on every step so the materials keep showing; `hidden` leaves only that section.
 * The card's state decides the step (lib/acoustics/simulation-steps.ts).
 */

'use client';

import type { ReactNode } from 'react';
import type { SimulationStep } from '@/types/acoustics';
import { simulationClickableSteps } from '@/lib/acoustics/simulation-steps';
import { SimulationRerunPrompt, SimulationStepBar } from './SimulationSteps';

export interface SimulationStepsBodyProps {
  view: SimulationStep;
  reached: SimulationStep;
  running: boolean;
  completed: boolean;
  /** The card's settings; `body` replaces them (Check, Run), `hidden` hides them (Results). */
  renderSetup: (step: { body?: ReactNode; hidden: boolean }) => ReactNode;
  /** The Check step's body. */
  check?: ReactNode;
  /** The Run step's body (only while running). */
  runStep?: ReactNode;
  /** The results of a generated card. */
  results?: ReactNode;
  /** Problems the last run reported (wave solver): under the settings, or above the results. */
  runProblems?: ReactNode;
  /** A generated card whose settings changed since its run (reset on Setup, re-run on Results). */
  dirty: boolean;
  /** The user may edit (not the share view). */
  canEdit: boolean;
  /** The account may run simulations. */
  canSimulate: boolean;
  /** A step of the bar was clicked; omitted = the bar is not clickable. */
  onStep?: (step: SimulationStep) => void;
  /** Restore the last run's settings. */
  onReset: () => void;
  /** Re-run from Results: now, or after the geometry check. */
  onRunNow: () => void;
  onCheckFirst: () => void;
}

/**
 * Usage:
 * ```tsx
 * <SimulationStepsBody view="setup" reached="setup" running={false} completed={false}
 *   renderSetup={({ body, hidden }) => <SimulationSetupContent stepBody={body} bodyHidden={hidden} ... />}
 *   check={<SimulationCheckPanel ... />} dirty={false} canEdit canSimulate
 *   onStep={setStep} onReset={reset} onRunNow={run} onCheckFirst={openCheck} />
 * ```
 */
export function SimulationStepsBody({
  view, reached, running, completed, renderSetup, check, runStep, results, runProblems,
  dirty, canEdit, canSimulate, onStep, onReset, onRunNow, onCheckFirst,
}: SimulationStepsBodyProps) {
  const stepBar = (
    <SimulationStepBar
      step={view}
      reached={reached}
      running={running}
      onBlue={completed}
      clickable={simulationClickableSteps({ running, completed })}
      onReset={dirty && !running && canEdit ? onReset : undefined}
      onStep={onStep}
    />
  );

  if (!completed) {
    const body = view === 'check' ? check : view === 'run' ? runStep : undefined;
    return (
      <>
        {stepBar}
        {renderSetup({ body, hidden: false })}
        {runProblems}
      </>
    );
  }

  if (view === 'setup' || view === 'check') {
    return (
      <>
        {stepBar}
        {renderSetup({ body: view === 'check' ? check : undefined, hidden: false })}
      </>
    );
  }

  return (
    <>
      {stepBar}
      {renderSetup({ hidden: true })}
      {running && runStep}
      {dirty && !running && canEdit && canSimulate && (
        <SimulationRerunPrompt onRunNow={onRunNow} onCheckFirst={onCheckFirst} />
      )}
      {runProblems}
      {results}
    </>
  );
}
