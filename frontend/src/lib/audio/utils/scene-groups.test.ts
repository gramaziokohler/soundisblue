import { describe, expect, it } from 'vitest';
import {
  buildMuteSoloGroups,
  groupVolumeOffsetDb,
  sceneGroupKey,
  sceneGroupRows,
  sceneGroupsOf,
  withSceneGroupAdded,
  withSceneGroupRemoved,
  withSceneGroupRenamed,
  withoutSceneGroupKeys,
  cardsLeavingSceneGroup,
} from './scene-groups';
import { SHARED_SCENE_GROUP_ID } from '@/utils/constants';
import type { SceneGroup } from '@/types/sceneGroup';

const area = { polygon: [[0, 0], [4, 0], [4, 3]] as [number, number][], z_min: 0, z_max: 3 };
const kitchen: SceneGroup = { id: 'z1', name: 'Kitchen', kind: 'zone', zone: { area, objectIds: ['o1'], peopleShare: 0.4 } };
const lounge: SceneGroup = { id: 'z2', name: 'Lounge', kind: 'zone', zone: { area, objectIds: ['o2'], peopleShare: 0.6 } };
const mine: SceneGroup = { id: 'c1', name: 'Mine', kind: 'custom' };

// Card 0 is a context card, cards 1 and 2 are scenes (S1 with groups, S2 without).
const analysisConfigs = [
  { type: 'model-analysis' },
  { type: 'scenario', scene_id: 'S1', sceneGroups: [mine, kitchen, lounge] },
  { type: 'scenario', scene_id: 'S2' },
];
const soundConfigs = [
  { parentUsageOriginalIndex: 1 },
  { parentUsageOriginalIndex: 1, sceneGroupId: 'z2' },
  { parentUsageOriginalIndex: 2 },
  { parentUsageOriginalIndex: 1, sceneGroupId: 'z1' },
  { parentUsageOriginalIndex: 1, sceneGroupId: 'deleted' },
  { parentUsageOriginalIndex: 2, sceneGroupId: 'z1' },
];

describe('sceneGroupKey', () => {
  it('prefixes the group with its scene so a Shared group never leaks across scenes', () => {
    expect(sceneGroupKey('S1', SHARED_SCENE_GROUP_ID)).toBe('S1::shared');
    expect(sceneGroupKey('S1', 'z1')).not.toBe(sceneGroupKey('S2', 'z1'));
  });
});

describe('sceneGroupsOf', () => {
  it('lists Shared first, then zones in stored order, then custom groups', () => {
    expect(sceneGroupsOf(analysisConfigs[1]).map((g) => g.id)).toEqual([SHARED_SCENE_GROUP_ID, 'z1', 'z2', 'c1']);
  });

  it('gives a scene without groups only the Shared group', () => {
    expect(sceneGroupsOf(analysisConfigs[2]).map((g) => g.kind)).toEqual(['shared']);
    expect(sceneGroupsOf(undefined).map((g) => g.id)).toEqual([SHARED_SCENE_GROUP_ID]);
  });
});

describe('sceneGroupRows', () => {
  it('a scene with no sceneGroups gives exactly one Shared row with every card', () => {
    const rows = sceneGroupRows(2, analysisConfigs, soundConfigs);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ key: 'S2::shared', cardIndices: [2, 5] });
    expect(rows[0].group.kind).toBe('shared');
  });

  it('orders the rows and puts each card in its group, ascending', () => {
    const rows = sceneGroupRows(1, analysisConfigs, soundConfigs);
    expect(rows.map((r) => [r.group.id, r.cardIndices])).toEqual([
      [SHARED_SCENE_GROUP_ID, [0, 4]],
      ['z1', [3]],
      ['z2', [1]],
      ['c1', []],
    ]);
    expect(rows.map((r) => r.key)).toEqual(['S1::shared', 'S1::z1', 'S1::z2', 'S1::c1']);
  });

  it('sends a card whose group id is unknown or deleted to Shared', () => {
    const rows = sceneGroupRows(1, analysisConfigs, soundConfigs);
    expect(rows[0].cardIndices).toContain(4);
  });
});

describe('group mutations', () => {
  it('adds a group once and never a second Shared group', () => {
    const added = withSceneGroupAdded([kitchen], lounge);
    expect(added.map((g) => g.id)).toEqual(['z1', 'z2']);
    expect(withSceneGroupAdded(added, lounge)).toBe(added);
    expect(withSceneGroupAdded(undefined, { id: SHARED_SCENE_GROUP_ID, name: 'x', kind: 'shared' })).toEqual([]);
  });

  it('renames a group', () => {
    expect(withSceneGroupRenamed([kitchen, lounge], 'z2', 'Living room')[1].name).toBe('Living room');
  });

  it('removing a group re-homes its cards to Shared', () => {
    const remaining = withSceneGroupRemoved(analysisConfigs[1].sceneGroups, 'z1');
    expect(remaining.map((g) => g.id)).toEqual(['c1', 'z2']);
    // Only cards of that scene that sat in that group move.
    expect(cardsLeavingSceneGroup(soundConfigs, 1, 'z1')).toEqual([3]);
    const after = { ...analysisConfigs[1], sceneGroups: remaining };
    const moved = soundConfigs.map((c, i) => (i === 3 ? { ...c, sceneGroupId: undefined } : c));
    const rows = sceneGroupRows(1, [analysisConfigs[0], after, analysisConfigs[2]], moved);
    expect(rows.map((r) => r.group.id)).toEqual([SHARED_SCENE_GROUP_ID, 'z2', 'c1']);
    expect(rows[0].cardIndices).toEqual([0, 3, 4]);
  });
});

describe('buildMuteSoloGroups', () => {
  it('maps a prompt (and a speech line) to its scene group key', () => {
    const groups = buildMuteSoloGroups(soundConfigs, analysisConfigs, new Set(['S1::z1']), new Set());
    expect(groups.groupOfPrompt(1)).toBe('S1::z2');
    expect(groups.groupOfPrompt(3)).toBe('S1::z1');
    expect(groups.groupOfPrompt(30002)).toBe('S1::z1');
    expect(groups.groupOfPrompt(4)).toBe('S1::shared');
    // S2 stores no groups: z1 is unknown there.
    expect(groups.groupOfPrompt(5)).toBe('S2::shared');
    expect(groups.mutedGroups.has('S1::z1')).toBe(true);
  });

  it('has no group for a card outside any scene', () => {
    const groups = buildMuteSoloGroups([{}], analysisConfigs, new Set(), new Set());
    expect(groups.groupOfPrompt(0)).toBeNull();
    expect(groups.groupOfPrompt(9)).toBeNull();
  });
});

describe('groupVolumeOffsetDb', () => {
  const groupOf = (pi: number) => (pi === 0 ? 'S1::z1' : pi === 1 ? 'S1::shared' : null);

  it('adds the group fader on top of the track level', () => {
    const volumes = { 'S1::z1': -6 };
    expect(-20 + groupVolumeOffsetDb(groupOf, 0, volumes)).toBe(-26);
    expect(groupVolumeOffsetDb(groupOf, 1, volumes)).toBe(0);
  });

  it('is 0 for a sound without a group or prompt', () => {
    expect(groupVolumeOffsetDb(groupOf, 2, { 'S1::z1': 3 })).toBe(0);
    expect(groupVolumeOffsetDb(groupOf, undefined, { 'S1::z1': 3 })).toBe(0);
    expect(groupVolumeOffsetDb(groupOf, null, { 'S1::z1': 3 })).toBe(0);
  });
});

describe('withoutSceneGroupKeys', () => {
  it('drops the mute, solo and volume of the matching keys only', () => {
    const next = withoutSceneGroupKeys(
      {
        mutedGroups: new Set(['S1::z1', 'S2::shared']),
        soloedGroups: new Set(['S1::shared']),
        groupVolumesDb: { 'S1::z1': -3, 'S2::shared': 2 },
      },
      (key) => key.startsWith('S1::'),
    );
    expect([...next.mutedGroups]).toEqual(['S2::shared']);
    expect(next.soloedGroups.size).toBe(0);
    expect(next.groupVolumesDb).toEqual({ 'S2::shared': 2 });
  });
});
