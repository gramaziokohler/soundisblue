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
  cardsInSceneGroup,
  findSceneGroupByKey,
  nextCustomGroupName,
  sceneGroupColorVar,
  staleSceneGroupKeys,
} from './scene-groups';
import { buildDawDisplayRows, groupIdAfterReorder, scenePanelGroupLayout } from './scene-group-layout';
import { DAW, SHARED_SCENE_GROUP_ID } from '@/utils/constants';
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
    expect(groups.mutedGroups.has('S1::z1')).toBe(true);
  });

  it('puts no card of a scene without stored groups in a group, so a stale Shared key cannot silence it', () => {
    const groups = buildMuteSoloGroups(soundConfigs, analysisConfigs, new Set(['S2::shared']), new Set());
    // S2 stores no groups (z1 is unknown there): no header, no group.
    expect(groups.groupOfPrompt(2)).toBeNull();
    expect(groups.groupOfPrompt(5)).toBeNull();
  });

  it('has no group for a card outside any scene', () => {
    const groups = buildMuteSoloGroups([{}], analysisConfigs, new Set(), new Set());
    expect(groups.groupOfPrompt(0)).toBeNull();
    expect(groups.groupOfPrompt(9)).toBeNull();
  });
});

describe('staleSceneGroupKeys', () => {
  const keys = ['S1::shared', 'S1::z1', 'S1::z2', 'S1::c1', 'S2::shared', 'S2::z1'];
  const dropped = (before: SceneGroup[] | undefined, after: SceneGroup[] | undefined) =>
    keys.filter(staleSceneGroupKeys('S1', before, after));

  it('drops the keys of the removed groups while other groups stay', () => {
    expect(dropped([kitchen, lounge, mine], [mine])).toEqual(['S1::z1', 'S1::z2']);
  });

  it('drops every key of the scene once only Shared is left', () => {
    expect(dropped([kitchen], [])).toEqual(['S1::shared', 'S1::z1', 'S1::z2', 'S1::c1']);
    expect(dropped(undefined, undefined)).toEqual(['S1::shared', 'S1::z1', 'S1::z2', 'S1::c1']);
  });

  it('drops nothing when no group goes', () => {
    expect(dropped([kitchen, mine], [kitchen, mine])).toEqual([]);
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

describe('buildDawDisplayRows', () => {
  const layout = { trackHeight: 40, headerHeight: DAW.GROUP_HEADER_HEIGHT, summaryHeight: DAW.GROUP_SUMMARY_HEIGHT };
  const track = (id: string, cardIndex: number, category?: string) => ({ id, cardIndex, category });
  const keyOf = (t: { cardIndex: number; category?: string }) => ({ cardIndex: t.cardIndex, category: t.category });

  it('a scene with only the Shared group shows no header and keeps the category order', () => {
    const tracks = [track('a', 5, 'speech'), track('b', 2, 'background'), track('c', 2, 'sound_event')];
    const { rows, totalHeight } = buildDawDisplayRows(tracks, keyOf, analysisConfigs, soundConfigs, { ...layout, collapsed: {} });
    expect(rows.map((r) => r.kind)).toEqual(['track', 'track', 'track']);
    expect(rows.map((r) => (r.kind === 'track' ? r.row.id : ''))).toEqual(['b', 'c', 'a']);
    expect(rows.map((r) => r.rowTop)).toEqual([0, 40, 80]);
    expect(totalHeight).toBe(120);
  });

  it('puts a header before each group (Shared first, empty groups too) with rowTop past the headers', () => {
    const tracks = [track('t1', 1, 'sound_event'), track('t0', 0, 'sound_event'), track('t3', 3, 'background')];
    const { rows, totalHeight } = buildDawDisplayRows(tracks, keyOf, analysisConfigs, soundConfigs, { ...layout, collapsed: {} });
    expect(rows.map((r) => (r.kind === 'track' ? r.row.id : `${r.kind}:${r.key}`))).toEqual([
      'header:S1::shared', 't0', 'header:S1::z1', 't3', 'header:S1::z2', 't1', 'header:S1::c1',
    ]);
    const h = DAW.GROUP_HEADER_HEIGHT;
    expect(rows.map((r) => r.rowTop)).toEqual([0, h, h + 40, 2 * h + 40, 2 * h + 80, 3 * h + 80, 3 * h + 120]);
    expect(totalHeight).toBe(4 * h + 120);
    const header = rows[0];
    expect(header.kind === 'header' && header.soundCount).toBe(2);
  });

  it('a collapsed group keeps its header and one summary lane holding its tracks', () => {
    const tracks = [track('t0', 0), track('t4', 4), track('t3', 3)];
    const { rows } = buildDawDisplayRows(tracks, keyOf, analysisConfigs, soundConfigs, {
      ...layout, collapsed: { 'S1::shared': true },
    });
    expect(rows[0]).toMatchObject({ kind: 'header', key: 'S1::shared', collapsed: true });
    expect(rows[1]).toMatchObject({ kind: 'summary', key: 'S1::shared', rowTop: DAW.GROUP_HEADER_HEIGHT, height: DAW.GROUP_SUMMARY_HEIGHT });
    expect(rows[1].kind === 'summary' && rows[1].rows.map((t) => t.id)).toEqual(['t0', 't4']);
    expect(rows[2]).toMatchObject({ kind: 'header', key: 'S1::z1', rowTop: DAW.GROUP_HEADER_HEIGHT + DAW.GROUP_SUMMARY_HEIGHT });
  });

  it('lists tracks outside any scene last, without a header', () => {
    const { rows } = buildDawDisplayRows([track('x', 9), track('t3', 3)], keyOf, analysisConfigs, soundConfigs, { ...layout, collapsed: {} });
    expect(rows.map((r) => (r.kind === 'track' ? r.row.id : r.kind))).toEqual(['header', 'header', 't3', 'header', 'header', 'x']);
  });
});

describe('scenePanelGroupLayout', () => {
  it('orders cards by group and places each header (empty groups too) before its first card', () => {
    const layout = scenePanelGroupLayout(sceneGroupRows(1, analysisConfigs, soundConfigs));
    expect(layout.order).toEqual([0, 4, 3, 1]);
    expect(layout.groupKeyAt).toEqual(['S1::shared', 'S1::shared', 'S1::z1', 'S1::z2']);
    expect([...layout.headersAt.entries()].map(([at, rows]) => [at, rows.map((r) => r.group.id)])).toEqual([
      [0, [SHARED_SCENE_GROUP_ID]], [2, ['z1']], [3, ['z2']], [4, ['c1']],
    ]);
  });
});

describe('groupIdAfterReorder', () => {
  const ids = ['shared', 'shared', 'z1', 'z2'];
  it('takes the group of the card now above the moved one', () => {
    expect(groupIdAfterReorder(ids, 0, 2)).toBe('z1');
    expect(groupIdAfterReorder(ids, 3, 1)).toBe('shared');
  });
  it('takes the group of the card below when moved to the top', () => {
    expect(groupIdAfterReorder(ids, 3, 0)).toBe('shared');
    expect(groupIdAfterReorder(['z1', 'z2'], 1, 0)).toBe('z1');
  });
});

describe('scene group lookups', () => {
  it('finds a group by its key and the cards (prompts) that play in it', () => {
    expect(findSceneGroupByKey('S1::z2', analysisConfigs)).toMatchObject({ usageIndex: 1, group: { id: 'z2' } });
    expect(findSceneGroupByKey('S2::shared', analysisConfigs)).toMatchObject({ usageIndex: 2, group: { kind: 'shared' } });
    expect(findSceneGroupByKey('S9::z1', analysisConfigs)).toBeNull();
    expect(cardsInSceneGroup('S1::shared', soundConfigs, analysisConfigs)).toEqual([0, 4]);
    // A scene without stored groups shows no group header: no card plays in its Shared key.
    expect(cardsInSceneGroup('S2::shared', soundConfigs, analysisConfigs)).toEqual([]);
  });

  it('names a new custom group with the first free number', () => {
    expect(nextCustomGroupName([kitchen])).toBe('Group 1');
    expect(nextCustomGroupName([{ id: 'a', name: 'Group 1', kind: 'custom' }, { id: 'b', name: 'Group 3', kind: 'custom' }])).toBe('Group 2');
  });

  it('gives Shared the neutral swatch and the other groups the series colours in display order', () => {
    const groups = sceneGroupsOf(analysisConfigs[1]);
    expect(groups.map((g) => sceneGroupColorVar(groups, g.id))).toEqual([
      '--color-secondary-hover', '--series-1', '--series-2', '--series-3',
    ]);
  });
});
