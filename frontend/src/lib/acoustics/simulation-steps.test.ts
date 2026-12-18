import { describe, expect, it } from 'vitest';
import { simulationClickableSteps, simulationStepReached, simulationStepView } from './simulation-steps';

const idle = { running: false, completed: false, blocked: false };

describe('simulation card steps', () => {
  it('opens a new card on Setup, and on Check once the user went there', () => {
    expect(simulationStepView(idle)).toBe('setup');
    expect(simulationStepView({ ...idle, chosen: 'check' })).toBe('check');
    // a run that ended without results (cancelled, failed) goes back to Check
    expect(simulationStepView({ ...idle, chosen: 'run' })).toBe('check');
    expect(simulationStepView({ ...idle, chosen: 'results' })).toBe('setup');
  });

  it('shows Run while running unless Setup or Check was opened', () => {
    const running = { ...idle, running: true };
    expect(simulationStepView(running)).toBe('run');
    expect(simulationStepView({ ...running, chosen: 'setup' })).toBe('setup');
    expect(simulationStepView({ ...running, chosen: 'check' })).toBe('check');
    expect(simulationStepView({ ...running, chosen: 'results' })).toBe('run');
    expect(simulationStepReached({ ...running, chosen: 'setup' })).toBe('run');
  });

  it('shows Results on a completed card unless Setup or Check was opened', () => {
    const done = { ...idle, completed: true };
    expect(simulationStepView(done)).toBe('results');
    expect(simulationStepView({ ...done, chosen: 'run' })).toBe('results');
    expect(simulationStepView({ ...done, chosen: 'setup' })).toBe('setup');
    expect(simulationStepReached({ ...done, chosen: 'check' })).toBe('results');
  });

  it('shows Check when geometry errors stopped the run', () => {
    expect(simulationStepView({ ...idle, blocked: true, chosen: 'setup' })).toBe('check');
    expect(simulationStepView({ ...idle, completed: true, blocked: true })).toBe('check');
    // a blocked index left from an earlier attempt does not take over a running card
    expect(simulationStepView({ ...idle, running: true, blocked: true })).toBe('run');
  });

  it('reaches only the steps a card has been to', () => {
    expect(simulationStepReached(idle)).toBe('setup');
    expect(simulationStepReached({ ...idle, chosen: 'check' })).toBe('check');
  });

  it('lets the user open Run only while running, Results only once completed', () => {
    expect(simulationClickableSteps(idle)).toEqual(['setup', 'check']);
    expect(simulationClickableSteps({ running: true, completed: false })).toEqual(['setup', 'check', 'run']);
    expect(simulationClickableSteps({ running: false, completed: true })).toEqual(['setup', 'check', 'results']);
    expect(simulationClickableSteps({ running: true, completed: true })).toEqual(['setup', 'check', 'run']);
  });
});
