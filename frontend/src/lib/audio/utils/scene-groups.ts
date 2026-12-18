/**
 * Sound groups of a scene — pure helpers shared by the DAW, the scene panel, the stores and the mute / solo /
 * volume resolution.
 *
 * - A scene card stores its zone and custom groups (`sceneGroups`); the Shared group is implicit and first.
 * - A sound card names its group with `sceneGroupId`; unset, unknown or deleted = Shared, so scenes saved
 *   before groups existed load as one Shared group (no migration).
 * - Group state (mute, solo, volume, collapse, hover) is keyed `sceneGroupKey(sceneId, groupId)`: a bare
 *   group id ('shared') would leak a mute from one scene into every other one.
 */

import type { MuteSoloGroups } from '@/lib/audio/utils/mute-solo';
import { cardIndexOfPrompt } from '@/lib/audio/utils/mute-solo';
import type { SceneGroup, SceneGroupKind } from '@/types/sceneGroup';
import {
  CUSTOM_SCENE_GROUP_NAME_PREFIX,
  SCENE_GROUP_KEY_SEPARATOR,
  SHARED_SCENE_GROUP_ID,
  SHARED_SCENE_GROUP_NAME,
} from '@/utils/constants';

/** The scene-card fields groups read (any analysis config fits). */
export interface SceneGroupCard {
  scene_id?: string;
  sceneGroups?: SceneGroup[];
}

/** The sound-card fields groups read (any sound config fits). */
export interface SceneGroupSoundCard {
  parentUsageOriginalIndex?: number;
  sceneGroupId?: string;
}

/** One group of a scene with its sound cards (ascending card indices). */
export interface SceneGroupRow {
  group: SceneGroup;
  key: string;
  cardIndices: number[];
}

/** The mix state of every group, keyed by `sceneGroupKey`. */
export interface SceneGroupMix {
  mutedGroups: Set<string>;
  soloedGroups: Set<string>;
  groupVolumesDb: Record<string, number>;
}

const SHARED_GROUP: SceneGroup = { id: SHARED_SCENE_GROUP_ID, name: SHARED_SCENE_GROUP_NAME, kind: 'shared' };

/** Display order of the stored groups, after Shared. */
const STORED_KIND_ORDER: readonly SceneGroupKind[] = ['zone', 'custom'];

/** State key of a group: scoped by its scene. */
export function sceneGroupKey(sceneId: string, groupId: string): string {
  return `${sceneId}${SCENE_GROUP_KEY_SEPARATOR}${groupId}`;
}

/** Key prefix of every group of a scene. */
export function sceneGroupKeyPrefix(sceneId: string): string {
  return `${sceneId}${SCENE_GROUP_KEY_SEPARATOR}`;
}

/**
 * Id a scene's group keys use: its `scene_id`, or its card position while it has none yet (`withSceneIds`
 * assigns one as soon as the card enters the store).
 */
function sceneIdOf(card: SceneGroupCard | undefined, usageIndex: number): string {
  return card?.scene_id || `#${usageIndex}`;
}

/** Stored groups other than Shared (a stored 'shared' entry is ignored). */
function storedGroups(card: SceneGroupCard | undefined): SceneGroup[] {
  return (card?.sceneGroups ?? []).filter((g) => g.kind !== 'shared' && g.id !== SHARED_SCENE_GROUP_ID);
}

/** Groups of a scene in display order: Shared, then zones in stored order, then custom groups. */
export function sceneGroupsOf(card: SceneGroupCard | undefined): SceneGroup[] {
  const groups = storedGroups(card);
  return [SHARED_GROUP, ...STORED_KIND_ORDER.flatMap((kind) => groups.filter((g) => g.kind === kind))];
}

/** The group id a sound card plays in: its own when the scene still has that group, else Shared. */
function resolvedGroupId(card: SceneGroupCard | undefined, groupId: string | undefined): string {
  if (!groupId) return SHARED_SCENE_GROUP_ID;
  return storedGroups(card).some((g) => g.id === groupId) ? groupId : SHARED_SCENE_GROUP_ID;
}

/**
 * Every group of the scene at `usageIndex` with its sound cards. The scene's cards are those parented to it
 * (`getSceneSoundIndices`); Shared is always present, an empty zone / custom group is listed too.
 */
export function sceneGroupRows(
  usageIndex: number,
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>,
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>,
): SceneGroupRow[] {
  const card = analysisConfigs[usageIndex];
  const sceneId = sceneIdOf(card, usageIndex);
  const rows = sceneGroupsOf(card).map((group) => ({ group, key: sceneGroupKey(sceneId, group.id), cardIndices: [] as number[] }));
  const byId = new Map(rows.map((row) => [row.group.id, row]));
  soundConfigs.forEach((sound, index) => {
    if (sound?.parentUsageOriginalIndex !== usageIndex) return;
    byId.get(resolvedGroupId(card, sound.sceneGroupId))?.cardIndices.push(index);
  });
  return rows;
}

/**
 * What the prompt → group resolution reads from the scene cards (their ids and stored group ids), as one string:
 * React readers rebuild the resolver only when it changes, not on every scene-card edit.
 */
export function sceneGroupLayoutKey(analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>): string {
  return analysisConfigs
    .map((card) => `${card?.scene_id ?? ''}${SCENE_GROUP_KEY_SEPARATOR}${storedGroups(card).map((g) => g.id).join(',')}`)
    .join('|');
}

/**
 * Group key of each prompt (a speech line resolves to its card); null for a card outside any scene, and for a card of
 * a scene with no stored group (it shows no group header, so a stale Shared mute / solo / fader can never reach it).
 */
export function buildGroupOfPrompt(
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>,
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>,
): (promptIndex: number) => string | null {
  const byCard = soundConfigs.map((sound) => {
    const usageIndex = sound?.parentUsageOriginalIndex;
    if (usageIndex === undefined || usageIndex === null || usageIndex < 0) return null;
    const card = analysisConfigs[usageIndex];
    if (!card || storedGroups(card).length === 0) return null;
    return sceneGroupKey(sceneIdOf(card, usageIndex), resolvedGroupId(card, sound?.sceneGroupId));
  });
  return (promptIndex) => byCard[cardIndexOfPrompt(promptIndex)] ?? null;
}

/** The group input of `computeMuteSolo`. */
export function buildMuteSoloGroups(
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>,
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>,
  mutedGroups: ReadonlySet<string>,
  soloedGroups: ReadonlySet<string>,
): MuteSoloGroups {
  return { groupOfPrompt: buildGroupOfPrompt(soundConfigs, analysisConfigs), mutedGroups, soloedGroups };
}

/**
 * The group fader (dB) to add on top of a sound's own level: 0 without a prompt, a group or a stored volume.
 * The one place every playback / export / level site reads it from.
 */
export function groupVolumeOffsetDb(
  groupOfPrompt: (promptIndex: number) => string | null,
  promptIndex: number | null | undefined,
  groupVolumesDb: Readonly<Record<string, number>>,
): number {
  if (promptIndex === null || promptIndex === undefined) return 0;
  const key = groupOfPrompt(promptIndex);
  return key === null ? 0 : groupVolumesDb[key] ?? 0;
}

/** A scene's groups with `group` added (no Shared entry, no duplicate id). */
export function withSceneGroupAdded(groups: SceneGroup[] | undefined, group: SceneGroup): SceneGroup[] {
  const current = groups ?? [];
  if (group.kind === 'shared' || group.id === SHARED_SCENE_GROUP_ID) return current;
  if (current.some((g) => g.id === group.id)) return current;
  return [...current, group];
}

/** A scene's groups with one renamed. */
export function withSceneGroupRenamed(groups: SceneGroup[] | undefined, groupId: string, name: string): SceneGroup[] {
  return (groups ?? []).map((g) => (g.id === groupId ? { ...g, name } : g));
}

/** A scene's groups without one. */
export function withSceneGroupRemoved(groups: SceneGroup[] | undefined, groupId: string): SceneGroup[] {
  return (groups ?? []).filter((g) => g.id !== groupId);
}

/** Cards of the scene at `usageIndex` that sit in `groupId` (they go back to Shared when it is removed). */
export function cardsLeavingSceneGroup(
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>,
  usageIndex: number,
  groupId: string,
): number[] {
  const out: number[] = [];
  soundConfigs.forEach((sound, index) => {
    if (sound?.parentUsageOriginalIndex === usageIndex && sound.sceneGroupId === groupId) out.push(index);
  });
  return out;
}

/** The group mix without the keys `drop` matches (a removed group or scene). */
export function withoutSceneGroupKeys(mix: SceneGroupMix, drop: (key: string) => boolean): SceneGroupMix {
  return {
    mutedGroups: new Set([...mix.mutedGroups].filter((key) => !drop(key))),
    soloedGroups: new Set([...mix.soloedGroups].filter((key) => !drop(key))),
    groupVolumesDb: Object.fromEntries(Object.entries(mix.groupVolumesDb).filter(([key]) => !drop(key))),
  };
}

/**
 * The group-mix keys (mute, solo, fader) of scene `sceneId` to drop when its stored groups go from `before` to
 * `after`: every key of the scene once only Shared is left, else the keys of the groups removed.
 */
export function staleSceneGroupKeys(
  sceneId: string,
  before: ReadonlyArray<SceneGroup> | undefined,
  after: ReadonlyArray<SceneGroup> | undefined,
): (key: string) => boolean {
  const remaining = storedGroups({ sceneGroups: [...(after ?? [])] });
  if (remaining.length === 0) {
    const prefix = sceneGroupKeyPrefix(sceneId);
    return (key) => key.startsWith(prefix);
  }
  const kept = new Set(remaining.map((g) => g.id));
  const removed = new Set(storedGroups({ sceneGroups: [...(before ?? [])] }).filter((g) => !kept.has(g.id)).map((g) => sceneGroupKey(sceneId, g.id)));
  return (key) => removed.has(key);
}

/** Group key → the scene (its card index) and the group; null when no scene card has that key. */
export function findSceneGroupByKey(
  key: string,
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>,
): { usageIndex: number; group: SceneGroup } | null {
  for (let usageIndex = 0; usageIndex < analysisConfigs.length; usageIndex++) {
    const card = analysisConfigs[usageIndex];
    if (!card) continue;
    const prefix = sceneGroupKeyPrefix(sceneIdOf(card, usageIndex));
    if (!key.startsWith(prefix)) continue;
    const group = sceneGroupsOf(card).find((g) => g.id === key.slice(prefix.length));
    if (group) return { usageIndex, group };
  }
  return null;
}

/** Card (= prompt) indices that play in the group `key`, ascending. */
export function cardsInSceneGroup(
  key: string,
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>,
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>,
): number[] {
  const groupOf = buildGroupOfPrompt(soundConfigs, analysisConfigs);
  const out: number[] = [];
  soundConfigs.forEach((_, index) => {
    if (groupOf(index) === key) out.push(index);
  });
  return out;
}

/** The scene of a sound card and its groups, for the "Move to group" menus. */
export interface SceneGroupChoices {
  usageIndex: number;
  /** Every group of the scene, in display order. */
  groups: SceneGroup[];
  /** Group the card plays in. */
  currentGroupId: string;
}

/** The groups a sound card can move to; null for a card outside any scene. */
export function sceneGroupChoices(
  cardIndex: number,
  soundConfigs: ReadonlyArray<SceneGroupSoundCard | undefined>,
  analysisConfigs: ReadonlyArray<SceneGroupCard | undefined>,
): SceneGroupChoices | null {
  const usageIndex = soundConfigs[cardIndex]?.parentUsageOriginalIndex;
  if (usageIndex === undefined || usageIndex < 0) return null;
  const card = analysisConfigs[usageIndex];
  if (!card) return null;
  return {
    usageIndex,
    groups: sceneGroupsOf(card),
    currentGroupId: resolvedGroupId(card, soundConfigs[cardIndex]?.sceneGroupId),
  };
}

/** `sceneGroupId` to store for a group: unset for Shared. */
export function storedSceneGroupId(groupId: string): string | undefined {
  return groupId === SHARED_SCENE_GROUP_ID ? undefined : groupId;
}

/** "Group N" with the smallest N no group of the scene uses yet. */
export function nextCustomGroupName(groups: ReadonlyArray<SceneGroup> | undefined): string {
  const taken = new Set((groups ?? []).map((g) => g.name));
  let n = 1;
  while (taken.has(`${CUSTOM_SCENE_GROUP_NAME_PREFIX} ${n}`)) n++;
  return `${CUSTOM_SCENE_GROUP_NAME_PREFIX} ${n}`;
}

/** Categorical colour tokens of the stored groups, in display order (repeats past the last one). */
const GROUP_SERIES_TOKENS = ['--series-1', '--series-2', '--series-3', '--series-4'] as const;
const SHARED_GROUP_TOKEN = '--color-secondary-hover';

/**
 * CSS custom property (name, without `var()`) of a group's swatch: neutral for Shared, then the series colours
 * by position among the scene's other groups, so the DAW, the scene panel and the 3D outline agree.
 */
export function sceneGroupColorVar(groups: ReadonlyArray<SceneGroup>, groupId: string): string {
  const stored = groups.filter((g) => g.kind !== 'shared');
  const at = stored.findIndex((g) => g.id === groupId);
  return at < 0 ? SHARED_GROUP_TOKEN : GROUP_SERIES_TOKENS[at % GROUP_SERIES_TOKENS.length];
}
