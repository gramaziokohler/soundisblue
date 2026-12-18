import { describe, it, expect } from 'vitest';
import {
  audibleSoundsInScene,
  computeMuteSolo,
  isTrackMuted,
  isTrackSoloed,
  soundsInActiveScene,
  type MuteSoloGroups,
} from './mute-solo';

// Two scenes: cards 0,1 in scene 10; card 2 in scene 20. Card 0 has two variants.
const cards = [{ parentUsageOriginalIndex: 10 }, { parentUsageOriginalIndex: 10 }, { parentUsageOriginalIndex: 20 }];
const sounds = [
  { id: 'a1', prompt_index: 0 },
  { id: 'a2', prompt_index: 0 },
  { id: 'b', prompt_index: 1 },
  { id: 'c', prompt_index: 2 },
];
const none = new Set<string>();

describe('computeMuteSolo', () => {
  it('nothing silenced by default', () => {
    expect(computeMuteSolo(sounds, none, none, null).silencedIds.size).toBe(0);
  });

  it('a muted variant mutes its whole track, including variants added later', () => {
    const state = computeMuteSolo(sounds, new Set(['a1']), none, null);
    expect([...state.silencedIds].sort()).toEqual(['a1', 'a2']);
    expect(isTrackMuted(state, 'a2')).toBe(true);
    expect(state.silencedPrompts).toEqual(new Set([0]));
  });

  it('solo silences the other tracks of the scope', () => {
    const scene = soundsInActiveScene(sounds, cards, 10);
    const state = computeMuteSolo(scene, none, new Set(['b']), null);
    expect([...state.silencedIds].sort()).toEqual(['a1', 'a2']);
    expect(isTrackSoloed(state, 'b')).toBe(true);
  });

  it('a solo in another scene does not silence this scene', () => {
    const sceneB = soundsInActiveScene(sounds, cards, 20);
    const state = computeMuteSolo(sceneB, none, new Set(['a1', 'a2']), null);
    expect(state.soloActive).toBe(false);
    expect(state.silencedIds.size).toBe(0);
  });

  it('pending placeholders are never silenced', () => {
    const state = computeMuteSolo([...sounds, { id: 'pending_3', prompt_index: 3, isPending: true }], none, new Set(['b']), null);
    expect(state.silencedIds.has('pending_3')).toBe(false);
  });

  it('audibleSoundsInScene keeps only audible sounds of the active scene', () => {
    expect(audibleSoundsInScene(sounds, cards, 10, new Set(['b']), none, null).map((s) => s.id)).toEqual(['a1', 'a2']);
    expect(audibleSoundsInScene(sounds, cards, 20, none, new Set(['b']), null).map((s) => s.id)).toEqual(['c']);
  });
});

describe('computeMuteSolo with scene groups', () => {
  // Scene 10 ("A"): card 0 in zone z1, card 1 in Shared. Scene 20 ("B"): card 2 in Shared.
  const groupOf: Record<number, string> = { 0: 'A::z1', 1: 'A::shared', 2: 'B::shared' };
  const groups = (muted: string[], soloed: string[]): MuteSoloGroups => ({
    groupOfPrompt: (pi) => groupOf[pi] ?? null,
    mutedGroups: new Set(muted),
    soloedGroups: new Set(soloed),
  });
  const sceneA = soundsInActiveScene(sounds, cards, 10);
  const sceneB = soundsInActiveScene(sounds, cards, 20);

  it('a group mute silences only the tracks of that group', () => {
    const state = computeMuteSolo(sceneA, none, none, groups(['A::z1'], []));
    expect([...state.silencedIds].sort()).toEqual(['a1', 'a2']);
    expect(state.mutedGroups).toEqual(new Set(['A::z1']));
    expect(state.soloActive).toBe(false);
  });

  it('a group solo silences the other groups', () => {
    const state = computeMuteSolo(sceneA, none, none, groups([], ['A::z1']));
    expect([...state.silencedIds]).toEqual(['b']);
    expect(state.soloActive).toBe(true);
    expect(state.soloedGroups).toEqual(new Set(['A::z1']));
  });

  it("a track's own mute wins over its group's solo", () => {
    // a1/a2 are the variants of card 0 (zone z1): muting it inside the soloed zone keeps it silent.
    const state = computeMuteSolo(sceneA, new Set(['a1']), none, groups([], ['A::z1']));
    expect([...state.silencedIds].sort()).toEqual(['a1', 'a2', 'b']);
  });

  it('a track solo and a group solo add up', () => {
    const withTrack = computeMuteSolo(sceneA, none, new Set(['b']), groups([], ['A::z1']));
    expect(withTrack.silencedIds.size).toBe(0);
    const three = [...sceneA, { id: 'd', prompt_index: 3 }];
    const state = computeMuteSolo(three, none, new Set(['b']), {
      ...groups([], ['A::z1']),
      groupOfPrompt: (pi) => (pi === 3 ? 'A::z2' : groupOf[pi] ?? null),
    });
    expect([...state.silencedIds]).toEqual(['d']);
  });

  it('a group soloed in scene A does not silence scene B', () => {
    const state = computeMuteSolo(sceneB, none, none, groups(['A::z1'], ['A::z1']));
    expect(state.soloActive).toBe(false);
    expect(state.silencedIds.size).toBe(0);
    expect(state.soloedGroups.size).toBe(0);
    expect(state.mutedGroups.size).toBe(0);
  });

  it('pending placeholders of a muted group are never silenced', () => {
    const state = computeMuteSolo([...sceneA, { id: 'pending_0', prompt_index: 0, isPending: true }], none, none, groups(['A::z1'], []));
    expect(state.silencedIds.has('pending_0')).toBe(false);
  });

  it('audibleSoundsInScene applies the group state', () => {
    expect(audibleSoundsInScene(sounds, cards, 10, none, none, groups(['A::z1'], [])).map((s) => s.id)).toEqual(['b']);
  });
});
