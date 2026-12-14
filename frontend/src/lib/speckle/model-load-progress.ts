/**
 * Phased progress for opening a model.
 *
 * `computeModelLoadOverall` maps a phase + in-phase fraction onto one monotonic
 * 0–1 bar (MODEL_LOAD_PROGRESS weights).
 */
import { MODEL_LOAD_PROGRESS } from '@/utils/constants';
import type { ModelLoadPhase, ModelLoadProgress } from '@/types';

type FixedPhase = keyof typeof MODEL_LOAD_PROGRESS.FIXED_PHASE_RANGES;
type LoaderPhase = keyof typeof MODEL_LOAD_PROGRESS.LOADER_PHASE_WEIGHTS;

const LOADER_PHASE_ORDER: readonly LoaderPhase[] = ['downloading', 'converting', 'building'];

const clamp01 = (v: number) => Math.max(0, Math.min(1, v));

function isFixedPhase(phase: ModelLoadPhase): phase is FixedPhase {
  return phase in MODEL_LOAD_PROGRESS.FIXED_PHASE_RANGES;
}

/**
 * Overall bar value for `phase` at `fraction` (0–1) of that phase. Loader phases
 * are placed inside resource part `partIndex` of `partCount`, so a multi-URL
 * model never moves the bar backwards between parts.
 */
function computeModelLoadOverall(
  phase: ModelLoadPhase,
  fraction: number,
  partIndex = 0,
  partCount = 1,
): number {
  const f = clamp01(fraction);
  if (isFixedPhase(phase)) {
    const [start, end] = MODEL_LOAD_PROGRESS.FIXED_PHASE_RANGES[phase];
    return start + (end - start) * f;
  }
  const [spanStart, spanEnd] = MODEL_LOAD_PROGRESS.LOADER_SPAN;
  const count = Math.max(1, partCount);
  const partSize = (spanEnd - spanStart) / count;
  const weights = MODEL_LOAD_PROGRESS.LOADER_PHASE_WEIGHTS;
  let before = 0;
  for (const p of LOADER_PHASE_ORDER) {
    if (p === phase) break;
    before += weights[p];
  }
  const inPart = before + weights[phase] * f;
  return spanStart + partSize * (Math.min(partIndex, count - 1) + inPart);
}

/** Progress for a phase without item counts (fixed phases, `building`). */
export function phaseProgress(
  phase: ModelLoadPhase,
  fraction = 0,
  extra: Partial<ModelLoadProgress> = {},
): ModelLoadProgress {
  return {
    phase,
    overall: computeModelLoadOverall(phase, fraction, extra.partIndex, extra.partCount),
    ...extra,
  };
}
