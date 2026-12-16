import { describe, expect, it } from 'vitest';
import { formatMoveLength, planSeedFixes, type SeedFixSound } from './apply-seed-fix';
import type { PreflightSeedFix } from '@/types/simulationPreflight';

const sourceFix = (seed_id: string, from: [number, number, number], to: [number, number, number]): PreflightSeedFix => ({
  seed_id,
  seed_kind: 'source',
  from_position: from,
  to_position: to,
  moved_m: Math.hypot(to[0] - from[0], to[1] - from[1], to[2] - from[2]),
  clearance_m: 0.05,
});

const receiverFix = (seed_id: string, from: [number, number, number], to: [number, number, number]): PreflightSeedFix => ({
  ...sourceFix(seed_id, from, to),
  seed_kind: 'receiver',
});

const sound = (id: string, patch: Partial<SeedFixSound> = {}): SeedFixSound => ({
  id,
  position: [1, 2, 0],
  config_id: 'card-a',
  prompt_index: 0,
  ...patch,
});

const NO_RECEIVERS = new Set<string>();

describe('planSeedFixes', () => {
  it('moves an unlinked sound by the fix delta', () => {
    const plan = planSeedFixes(
      [sourceFix('pos_1', [1, 2, 0], [1, 2, 0.04])],
      { s1: 'pos_1' },
      [sound('s1')],
      NO_RECEIVERS,
    );
    expect(plan.positions).toEqual([{ soundId: 's1', position: [1, 2, 0.04] }]);
    expect(plan.offsets).toEqual([]);
    expect(plan.skipped).toBe(0);
  });

  it('gives a linked sound an offset instead of a new position', () => {
    const plan = planSeedFixes(
      [sourceFix('pos_1', [1, 2, 0], [1, 2, 0.04])],
      { s1: 'pos_1' },
      [sound('s1', { entity_index: 0 })],
      NO_RECEIVERS,
    );
    expect(plan.positions).toEqual([]);
    expect(plan.offsets).toEqual([{ soundId: 's1', offset: [0, 0, 0.04] }]);
  });

  it('accumulates onto an existing offset', () => {
    const plan = planSeedFixes(
      [sourceFix('pos_1', [1, 2, 0.1], [1, 2, 0.15])],
      { s1: 'pos_1' },
      [sound('s1', { entity_index: 0, simulation_offset: [0, 0, 0.1] })],
      NO_RECEIVERS,
    );
    expect(plan.offsets).toHaveLength(1);
    expect(plan.offsets[0].offset[2]).toBeCloseTo(0.15);
  });

  it('moves every card mapped to the seed', () => {
    const plan = planSeedFixes(
      [sourceFix('pos_1', [1, 2, 0], [1, 2, 0.04])],
      { a: 'pos_1', b: 'pos_1' },
      [sound('a'), sound('b', { config_id: 'card-b', prompt_index: 1, position: [1.2, 2, 0] })],
      NO_RECEIVERS,
    );
    expect(plan.positions).toEqual([
      { soundId: 'a', position: [1, 2, 0.04] },
      { soundId: 'b', position: [1.2, 2, 0.04] },
    ]);
  });

  it('writes the variants of one card once', () => {
    const plan = planSeedFixes(
      [sourceFix('pos_1', [1, 2, 0], [1, 2, 0.04])],
      { v0: 'pos_1', v1: 'pos_1' },
      [sound('v0', { copy_index: 0 }), sound('v1', { copy_index: 1 })],
      NO_RECEIVERS,
    );
    expect(plan.positions).toHaveLength(1);
  });

  it('writes the variants of one linked card once, and each linked object separately', () => {
    const plan = planSeedFixes(
      [sourceFix('pos_1', [1, 2, 0], [1, 2, 0.04])],
      { v0: 'pos_1', v1: 'pos_1', w0: 'pos_1' },
      [
        sound('v0', { entity_index: 0 }),
        sound('v1', { entity_index: 0 }),
        sound('w0', { entity_index: 1 }),
      ],
      NO_RECEIVERS,
    );
    expect(plan.offsets.map((o) => o.soundId)).toEqual(['v0', 'w0']);
  });

  it('moves a receiver to the target position', () => {
    const plan = planSeedFixes(
      [receiverFix('r1', [0, 0, 0], [0, 0, 0.3])],
      {},
      [],
      new Set(['r1']),
    );
    expect(plan.receivers).toEqual([{ id: 'r1', position: [0, 0, 0.3] }]);
  });

  it('skips a receiver that no longer exists and a source with no sound', () => {
    const plan = planSeedFixes(
      [receiverFix('gone', [0, 0, 0], [0, 0, 0.3]), sourceFix('pos_9', [0, 0, 0], [0, 0, 0.1])],
      { s1: 'pos_1' },
      [sound('s1')],
      NO_RECEIVERS,
    );
    expect(plan.receivers).toEqual([]);
    expect(plan.positions).toEqual([]);
    expect(plan.skipped).toBe(2);
  });

  it('applies two issues carrying the same fix once', () => {
    const fix = sourceFix('pos_1', [1, 2, 0], [1, 2, 0.04]);
    const plan = planSeedFixes([fix, { ...fix }], { s1: 'pos_1' }, [sound('s1')], NO_RECEIVERS);
    expect(plan.positions).toEqual([{ soundId: 's1', position: [1, 2, 0.04] }]);
    expect(plan.skipped).toBe(0);
  });
});

describe('formatMoveLength', () => {
  it('reads centimetres below one metre and metres with two decimals from it', () => {
    expect(formatMoveLength(0.041)).toBe('4 cm');
    expect(formatMoveLength(0.001)).toBe('1 cm');
    expect(formatMoveLength(1)).toBe('1.00 m');
    expect(formatMoveLength(1.256)).toBe('1.26 m');
  });
});
