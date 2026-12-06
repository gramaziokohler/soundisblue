import { describe, expect, it } from 'vitest';
import type { SoundGenerationConfig } from '@/types';
import { insertOrchestrateIteration, removeOrchestrateIteration } from './orchestrate-iteration-edit';

const card = (
  entryId: string,
  expression: string[],
  extra: Partial<NonNullable<SoundGenerationConfig['orchestrateMeta']>> = {},
  orchestrateId = 'o1',
) => ({
  prompt: entryId,
  orchestrateMeta: {
    orchestrateId,
    entryId,
    trigger: { type: 'param', expression, delay: expression.map(() => 1) },
    variants: expression.map((_, i) => i + 1),
    allObjectIds: [],
    timestamps: expression.map((_, i) => `00:0${i}`),
    ...extra,
  },
}) as unknown as SoundGenerationConfig;

const meta = (c: SoundGenerationConfig) => c.orchestrateMeta!;

describe('removeOrchestrateIteration', () => {
  it('drops the slot from every per-iteration array', () => {
    const out = removeOrchestrateIteration([card('clara', ['0', 'after(clara#1)', 'after(clara#2)'])], 0, 1);
    expect(meta(out[0]).trigger.expression).toEqual(['0', '']);
    expect(meta(out[0]).trigger.delay).toEqual([1, 0]);
    expect(meta(out[0]).variants).toEqual([1, 3]);
    expect(meta(out[0]).timestamps).toEqual(['00:00', '00:02']);
  });

  it('renumbers references to later iterations in sibling entries', () => {
    const out = removeOrchestrateIteration([
      card('clara', ['0', '5', '10']),
      card('door', ['after(clara#3)', 'overlap(clara#1, clara#3)']),
    ], 0, 1);
    expect(meta(out[1]).trigger.expression).toEqual(['after(clara#2)', 'overlap(clara#1, clara#2)']);
    expect(meta(out[1]).trigger.delay).toEqual([1, 1]);
  });

  it('clears an expression whose only reference was removed, keeping other refs', () => {
    const out = removeOrchestrateIteration([
      card('clara', ['0', '5']),
      card('door', ['after(clara#2)', 'after(clara#1, clara#2)']),
    ], 0, 1);
    expect(meta(out[1]).trigger.expression).toEqual(['', 'after(clara#1)']);
    expect(meta(out[1]).trigger.delay).toEqual([0, 1]);
  });

  it('leaves other orchestrations and out-of-range indices untouched', () => {
    const configs = [card('clara', ['0', '5']), card('door', ['after(clara#2)'], {}, 'o2')];
    const out = removeOrchestrateIteration(configs, 0, 0);
    expect(out[1]).toBe(configs[1]);
    expect(removeOrchestrateIteration(configs, 0, 5)).toBe(configs);
    expect(removeOrchestrateIteration([{ prompt: 'x' } as SoundGenerationConfig], 0, 0)).toHaveLength(1);
  });

  it('pads short delay/variant arrays so slots stay aligned', () => {
    const out = removeOrchestrateIteration(
      [card('clara', ['0', '5', '10'], { variants: [2], trigger: { type: 'param', expression: ['0', '5', '10'], delay: [] } })],
      0, 0,
    );
    expect(meta(out[0]).variants).toEqual([1, 1]);
    expect(meta(out[0]).trigger.delay).toEqual([0, 0]);
  });
});

describe('insertOrchestrateIteration', () => {
  it('adds a hand-placed slot and shifts later references', () => {
    const out = insertOrchestrateIteration([
      card('clara', ['0', '5']),
      card('door', ['after(clara#2)']),
    ], 0, 1, 2);
    expect(meta(out[0]).trigger.expression).toEqual(['0', '', '5']);
    expect(meta(out[0]).trigger.delay).toEqual([1, 0, 1]);
    expect(meta(out[0]).variants).toEqual([1, 2, 2]);
    expect(meta(out[0]).timestamps).toEqual(['00:00', '', '00:01']);
    expect(meta(out[1]).trigger.expression).toEqual(['after(clara#3)']);
  });
});
