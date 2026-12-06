/**
 * Keep an orchestrated track's plan (`config.orchestrateMeta`) in step with DAW
 * clip deletes and inserts.
 *
 * The orchestrate bake re-derives a track's whole `soundTimestamps` array from
 * `orchestrateMeta.trigger.expression` (one slot per iteration). When a clip is
 * deleted or inserted only in `soundTimestamps`, the next bake (any drag, a
 * reload) restores the old slot count: the deleted clip comes back and the
 * remaining clips shift onto each other's slots.
 *
 * References from other entries of the same orchestration (`entry#N`) are
 * renumbered too; a reference to the removed iteration is dropped, and an
 * expression left with no reference is cleared (`''` = keep its placed time).
 */

import type { SoundGenerationConfig } from '@/types';
import { parseTriggerExpression } from '@/lib/audio/utils/trigger-ref';

type OrchestrateMeta = NonNullable<SoundGenerationConfig['orchestrateMeta']>;

/** Remove slot `idx` of an optional per-iteration array (no-op past its end). */
function spliceOut<T>(arr: T[] | undefined, idx: number): T[] | undefined {
  if (!arr || idx >= arr.length) return arr;
  return arr.filter((_, i) => i !== idx);
}

/** `arr` padded with `fill` up to `length` slots (parallel arrays may be shorter than the plan). */
function padTo<T>(arr: T[] | undefined, length: number, fill: T): T[] {
  const out = [...(arr ?? [])];
  while (out.length < length) out.push(fill);
  return out;
}

/** Insert `value` at `at` of an optional per-iteration array (no-op past its end). */
function spliceIn<T>(arr: T[] | undefined, at: number, value: T): T[] | undefined {
  if (!arr || at > arr.length) return arr;
  const next = [...arr];
  next.splice(at, 0, value);
  return next;
}

/**
 * Rewrite the references to `entryId` in one trigger expression with `mapIter`
 * (0-based old index → new index, or `null` to drop the reference). Expressions
 * that do not reference `entryId` are returned unchanged.
 */
function remapExpressionRefs(
  expr: string,
  entryId: string,
  knownEntryIds: ReadonlySet<string>,
  mapIter: (idx: number) => number | null,
): string {
  const parsed = parseTriggerExpression(expr, knownEntryIds);
  if (!parsed || !parsed.refs.some((r) => r.entryId === entryId)) return expr;
  const refs = parsed.refs.flatMap((r) => {
    if (r.entryId !== entryId) return [r];
    const next = mapIter(r.iterIdx);
    return next === null ? [] : [{ ...r, iterIdx: next }];
  });
  if (refs.length === 0) return '';
  return `${parsed.op}(${refs.map((r) => `${r.entryId}#${r.iterIdx + 1}`).join(', ')})`;
}

/** Apply `editOwn` to the edited config and renumber references from its siblings. */
function editOrchestration(
  configs: SoundGenerationConfig[],
  configIndex: number,
  editOwn: (meta: OrchestrateMeta) => OrchestrateMeta | null,
  mapIter: (idx: number) => number | null,
): SoundGenerationConfig[] {
  const own = configs[configIndex]?.orchestrateMeta;
  if (!own) return configs;
  const edited = editOwn(own);
  if (!edited) return configs;

  const knownEntryIds = new Set(
    configs
      .filter((c) => c.orchestrateMeta?.orchestrateId === own.orchestrateId)
      .map((c) => c.orchestrateMeta!.entryId),
  );
  return configs.map((c, i) => {
    const meta = i === configIndex ? edited : c.orchestrateMeta;
    if (!meta || meta.orchestrateId !== own.orchestrateId) return c;
    const expression = meta.trigger.expression.map((e) =>
      remapExpressionRefs(e, own.entryId, knownEntryIds, mapIter),
    );
    const refsChanged = expression.some((e, k) => e !== meta.trigger.expression[k]);
    if (i !== configIndex && !refsChanged) return c;
    const delay = refsChanged
      ? (meta.trigger.delay ?? []).map((d, k) => (expression[k] === '' && meta.trigger.expression[k] !== '' ? 0 : d))
      : meta.trigger.delay;
    return { ...c, orchestrateMeta: { ...meta, trigger: { ...meta.trigger, expression, delay } } };
  });
}

/**
 * Drop iteration `iterationIndex` from an orchestrated config's plan.
 * Returns `configs` unchanged when the config is not orchestrated or the
 * index is outside its plan.
 */
export function removeOrchestrateIteration(
  configs: SoundGenerationConfig[],
  configIndex: number,
  iterationIndex: number,
): SoundGenerationConfig[] {
  return editOrchestration(
    configs,
    configIndex,
    (meta) => {
      const slots = meta.trigger.expression.length;
      if (iterationIndex < 0 || iterationIndex >= slots) return null;
      return {
        ...meta,
        trigger: {
          ...meta.trigger,
          expression: spliceOut(meta.trigger.expression, iterationIndex)!,
          delay: spliceOut(padTo(meta.trigger.delay, slots, 0), iterationIndex)!,
        },
        variants: spliceOut(padTo(meta.variants, slots, 1), iterationIndex)!,
        timestamps: spliceOut(meta.timestamps, iterationIndex),
      };
    },
    (idx) => (idx === iterationIndex ? null : idx > iterationIndex ? idx - 1 : idx),
  );
}

/**
 * Insert a hand-placed iteration at `insertAt` in an orchestrated config's plan:
 * an empty expression (the bake keeps its DAW time) playing 1-based `variant`.
 */
export function insertOrchestrateIteration(
  configs: SoundGenerationConfig[],
  configIndex: number,
  insertAt: number,
  variant: number,
): SoundGenerationConfig[] {
  return editOrchestration(
    configs,
    configIndex,
    (meta) => {
      const slots = meta.trigger.expression.length;
      if (insertAt < 0 || insertAt > slots) return null;
      return {
        ...meta,
        trigger: {
          ...meta.trigger,
          expression: spliceIn(meta.trigger.expression, insertAt, '')!,
          delay: spliceIn(padTo(meta.trigger.delay, slots, 0), insertAt, 0)!,
        },
        variants: spliceIn(padTo(meta.variants, slots, 1), insertAt, variant)!,
        timestamps: spliceIn(meta.timestamps, insertAt, ''),
      };
    },
    (idx) => (idx >= insertAt ? idx + 1 : idx),
  );
}
