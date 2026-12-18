import { describe, expect, it } from 'vitest';
import { buildTriggerGraph, triggerLinePoints } from './daw-trigger-graph';

const meta = (orchestrateId: string, entryId: string, expression: string[] = []) => ({
  orchestrateMeta: { orchestrateId, entryId, trigger: { type: 'param', expression, delay: expression.map(() => 0) } },
});

describe('buildTriggerGraph', () => {
  it('links a clip to the entry it follows', () => {
    const configs = [meta('o1', 'door_1', ['0:05']), meta('o1', 'steps_1', ['after(door_1#1)'])];
    const sounds = [{ id: 'sA', cardIndex: 0 }, { id: 'sB', cardIndex: 1 }];
    const { forward, reverse } = buildTriggerGraph(configs, sounds);
    expect(forward.get('sB-0')).toEqual([{ soundId: 'sA', iterationIndex: 0 }]);
    expect(reverse.get('sA-0')).toEqual([{ soundId: 'sB', iterationIndex: 0 }]);
  });

  it('resolves an entry id inside its own orchestration when two zones reuse it', () => {
    // Two zone orchestrations both name an entry `footsteps_1`.
    const configs = [
      meta('kitchen', 'footsteps_1', ['0:01']),
      meta('kitchen', 'door_1', ['after(footsteps_1#1)']),
      meta('lounge', 'footsteps_1', ['0:03']),
      meta('lounge', 'door_1', ['after(footsteps_1#1)']),
    ];
    const sounds = [0, 1, 2, 3].map((i) => ({ id: `s${i}`, cardIndex: i }));
    const { forward } = buildTriggerGraph(configs, sounds);
    expect(forward.get('s1-0')).toEqual([{ soundId: 's0', iterationIndex: 0 }]);
    expect(forward.get('s3-0')).toEqual([{ soundId: 's2', iterationIndex: 0 }]);
  });

  it('ignores a reference to an entry of another orchestration', () => {
    const configs = [meta('kitchen', 'kettle_1', ['0:01']), meta('lounge', 'tv_1', ['after(kettle_1#1)'])];
    const sounds = [{ id: 's0', cardIndex: 0 }, { id: 's1', cardIndex: 1 }];
    expect(buildTriggerGraph(configs, sounds).forward.size).toBe(0);
  });
});

describe('triggerLinePoints', () => {
  const box = (left: number, right: number, y: number) => ({ left, right, y, halfHeight: 20 });

  it('joins two clips of one row from the end of the first to the start of the second', () => {
    expect(triggerLinePoints(box(100, 140, 50), box(200, 260, 50), 8)).toBe('140,50 200,50');
    expect(triggerLinePoints(box(200, 260, 50), box(100, 140, 50), 8)).toBe('140,50 200,50');
  });

  it('turns half-way between the clips when the dependent starts after the source ends', () => {
    expect(triggerLinePoints(box(100, 140, 50), box(200, 260, 130), 8)).toBe('140,50 170,50 170,130 200,130');
  });

  it('drops from the edge of the source row when the dependent starts before the source ends', () => {
    expect(triggerLinePoints(box(100, 300, 50), box(180, 240, 130), 8)).toBe('172,70 172,130 180,130');
    expect(triggerLinePoints(box(100, 300, 130), box(180, 240, 50), 8)).toBe('172,110 172,50 180,50');
  });
});
