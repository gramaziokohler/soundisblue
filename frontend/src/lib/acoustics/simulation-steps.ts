/**
 * The four steps of a simulation card (ray-tracing, wave-based, hybrid): Setup → Check → Run → Results.
 *
 * Pure rules of which step a card shows, how far it got and which steps can be opened; the card keeps
 * the step the user picked (transient, per config id) and these resolve it against the card's state.
 * Check and Run replace the settings; while a run is going, Setup and Check stay open (the run
 * carries on) and Run brings the progress back. A run stopped by geometry errors shows Check so
 * "Run anyway" is reachable.
 */

import type { SimulationStep } from '@/types/acoustics';

export const SIMULATION_STEPS: readonly { id: SimulationStep; label: string }[] = [
  { id: 'setup', label: 'Setup' },
  { id: 'check', label: 'Check' },
  { id: 'run', label: 'Run' },
  { id: 'results', label: 'Results' },
];

export interface SimulationStepState {
  /** The step the user picked last (undefined: none yet). */
  chosen?: SimulationStep;
  running: boolean;
  completed: boolean;
  /** The last run was stopped by geometry errors (awaiting "Run anyway"). */
  blocked: boolean;
}

const isSetupOrCheck = (step?: SimulationStep): step is 'setup' | 'check' => step === 'setup' || step === 'check';

/** The step whose body the card shows. */
export function simulationStepView({ chosen, running, completed, blocked }: SimulationStepState): SimulationStep {
  if (!running && blocked) return 'check';
  if (running) return isSetupOrCheck(chosen) ? chosen : 'run';
  if (completed) return isSetupOrCheck(chosen) ? chosen : 'results';
  // a new card: Run is only reached by starting; a run that ended without results goes back to Check
  return chosen === 'check' || chosen === 'run' ? 'check' : 'setup';
}

/** Furthest step reached: earlier steps show a check mark. */
export function simulationStepReached(state: SimulationStepState): SimulationStep {
  if (state.running) return 'run';
  if (state.completed) return 'results';
  return simulationStepView(state);
}

/** Steps the user can open by clicking the step bar. */
export function simulationClickableSteps({ running, completed }: Pick<SimulationStepState, 'running' | 'completed'>): SimulationStep[] {
  if (running) return ['setup', 'check', 'run'];
  if (completed) return ['setup', 'check', 'results'];
  return ['setup', 'check'];
}
