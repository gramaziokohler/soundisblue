/**
 * Sound prompts from the scenario pipeline's results (stateless), before orchestration: the foley + speech entries of
 * a scene, of each zone of a split scene (in its zone group), and the Shared group's beds.
 * `analysisStore.handleSendToSoundGeneration` collects them; page.tsx turns each into a sound card.
 *
 * Usage:
 * ```ts
 * const prompts = sc.zoneRuns?.length ? zonedScenePrompts(sc) : scenarioSourcePrompts(sc);
 * ```
 */

import type { ScenarioConfig, SharedBed, TextPromptResult } from '@/types/analysis';
import {
  LLM_SUGGESTED_INTERVAL_SECONDS,
  MAX_SEED_COPIES,
  SCENE_ZONES,
  TTS_VOICES,
  normalizeSoundCategory,
  resolveVoiceForCharacter,
} from '@/utils/constants';
import { defaultLevelDbA, foleyLevelDbA } from '@/lib/audio/utils/calibrated-level';

/** The results one pipeline run produced (a scene card, or one zone slot of it). */
type ScenarioResults = Pick<ScenarioConfig, 'scenarioId' | 'foleyResult' | 'speechResult' | 'selectedFoleyKeys'>;

const SECONDS_PER_MINUTE = 60;
/** Length (s) of a foley entry whose duration cannot be read, and of a background bed. */
const FALLBACK_FOLEY_DURATION_S = 10;
/** Length (s) and interval (s) of a speech card before TTS measures it. */
const SPEECH_PLACEHOLDER_S = 5;

/** "MM:SS" or plain seconds → seconds; `fallback` when unreadable. */
function parseDurationSec(d: string | undefined, fallback: number): number {
  const text = d ?? '';
  const colonIdx = text.indexOf(':');
  if (colonIdx !== -1) {
    const mm = parseFloat(text.slice(0, colonIdx)) || 0;
    const ss = parseFloat(text.slice(colonIdx + 1)) || 0;
    return mm * SECONDS_PER_MINUTE + ss;
  }
  const n = parseFloat(text);
  return isNaN(n) ? fallback : n;
}

function position3(pos: number[] | undefined): [number, number, number] | undefined {
  return Array.isArray(pos) && pos.length >= 3 ? [pos[0], pos[1], pos[2]] : undefined;
}

function isBackgroundCategory(category: string | undefined): boolean {
  const normalized = (category || '').toLowerCase().replace(/[\s-]+/g, '_');
  return normalized === 'background' || normalized === 'background_sound';
}

/**
 * Prompts of one pipeline run's selected foley entries and its speech blocks. Each carries a `scenarioSource` (raw
 * entry fields + user-editable copy counts), so orchestration can run at generation time from the user's edits.
 * With `sceneGroupId` (a zone slot) every prompt names that group and its id is prefixed with it, so two zones whose
 * agents reused the same entry ids still give distinct cards.
 */
export function scenarioSourcePrompts(results: ScenarioResults, sceneGroupId?: string): TextPromptResult[] {
  const prompts: TextPromptResult[] = [];
  const selectedKeys = new Set(results.selectedFoleyKeys ?? []);
  const scenarioId = results.scenarioId ?? '';
  const foleyId = results.foleyResult?.foleyId ?? null;
  const speechId = results.speechResult?.speechId ?? null;
  const promptId = (id: string) => (sceneGroupId ? `${sceneGroupId}:${id}` : id);
  const group = sceneGroupId ? { sceneGroupId } : {};

  // ── Foley sounds ──
  (results.foleyResult?.scenarios ?? []).forEach((scenario, si) => {
    scenario.sound_events.forEach((sound, ei) => {
      const key = `${scenario.scenario_title}__${sound.soundName}`;
      if (!selectedKeys.has(key)) return;
      const durationSec = parseDurationSec(sound.duration, FALLBACK_FOLEY_DURATION_S);
      const pos = sound.position;
      const involvedIds = sound.objectsInvolved?.filter(Boolean) ?? [];
      const linkedObjectId = involvedIds.length > 0 ? involvedIds[0] : null;
      const isBgFoley = isBackgroundCategory(sound.category);
      const linkedEntity = linkedObjectId ? { id: linkedObjectId, foleyPosition: position3(pos) } : undefined;

      prompts.push({
        id: promptId(`foley-${foleyId}-${si}-${ei}`),
        text: sound.description || sound.soundName,
        displayName: sound.soundName,
        selected: true,
        position: !linkedObjectId ? position3(pos) : undefined,
        entities: linkedEntity ? [{ ...linkedEntity }] : undefined,
        entity: linkedEntity ? { ...linkedEntity } : undefined,
        metadata: {
          level_dba: foleyLevelDbA(sound),
          duration_seconds: isBgFoley ? FALLBACK_FOLEY_DURATION_S : durationSec,
          interval_seconds: LLM_SUGGESTED_INTERVAL_SECONDS,
          timestamps: isBgFoley ? undefined : (sound.timestamps?.length ? sound.timestamps : undefined),
          category: sound.category,
          spatial: sound.spatial,
          one_shot: sound.oneShot,
          ...group,
          scenarioSource: {
            scenarioId,
            foleyId,
            speechId,
            entryId: sound.id,
            isSpeech: false,
            copyCount: isBgFoley ? 1 : Math.max(1, Math.min(MAX_SEED_COPIES, sound.copyCount ?? 1)),
            soundName: sound.soundName,
            description: sound.description,
            category: sound.category,
            duration: sound.duration ?? '',
            timestamps: sound.timestamps ?? [],
            objectsInvolved: involvedIds,
            position: Array.isArray(pos) ? pos : [],
            character: '',
            script: '',
            speechLines: [],
            ...(sound.recurrence && !isBgFoley ? { recurrence: sound.recurrence } : {}),
          },
        },
      });
    });
  });

  // ── Speech entries ──
  (results.speechResult?.speeches ?? []).forEach((speech, si) => {
    const speechLines = (speech.script ?? '')
      .split(';')
      .map((s) => s.trim())
      .filter(Boolean);
    const character = (speech.character || '').trim();
    const voiceName = resolveVoiceForCharacter(character) ?? TTS_VOICES[0].value;
    const pos = speech.position;

    prompts.push({
      id: promptId(`speech-${speechId}-${si}`),
      text: speech.script,
      displayName: character || speech.id,
      selected: true,
      position: position3(pos),
      metadata: {
        level_dba: defaultLevelDbA('speech'),
        duration_seconds: SPEECH_PLACEHOLDER_S,
        interval_seconds: SPEECH_PLACEHOLDER_S,
        timestamps: speech.timestamps?.length ? speech.timestamps : undefined,
        category: 'speech',
        ...group,
        scenarioSource: {
          scenarioId,
          foleyId,
          speechId,
          entryId: speech.id,
          isSpeech: true,
          copyCount: speechLines.length || 1,
          soundName: character || 'Speech',
          description: speech.script,
          category: 'speech',
          duration: '',
          timestamps: speech.timestamps ?? [],
          objectsInvolved: [],
          position: Array.isArray(pos) ? pos : [],
          character,
          script: speech.script,
          speechLines,
          voiceName,
          voiceStyle: speech.style || undefined,
        },
      },
    });
  });

  return prompts;
}

/**
 * One card per Shared-group bed of a split scene, at its own level. No `scenarioSource` (a bed is never orchestrated:
 * its timing is forced by code) and no group id (unset = the Shared group).
 */
export function sharedBedPrompts(beds: SharedBed[]): TextPromptResult[] {
  return beds.map((bed) => ({
    id: `${SCENE_ZONES.SHARED_BED_PROMPT_PREFIX}${bed.id}`,
    text: bed.description || bed.soundName,
    displayName: bed.soundName,
    selected: true,
    position: position3(bed.position),
    metadata: {
      // dB(A) at 1 m (in the room for a diffuse bed); a bed saved earlier holds "-42 dBFS" (+98).
      level_dba: foleyLevelDbA(bed),
      duration_seconds: parseDurationSec(bed.duration, FALLBACK_FOLEY_DURATION_S),
      interval_seconds: LLM_SUGGESTED_INTERVAL_SECONDS,
      category: normalizeSoundCategory(bed.category) ?? bed.category,
      // Only an explicit `false` is a global room tone; the crowd murmur points (`spatial: true`) stay positioned.
      spatial: bed.spatial !== false,
    },
  }));
}

/** Part of a split scene to send to sound generation: these zone groups and these Shared beds. */
export interface ZonedPromptScope {
  groupIds: string[];
  bedIds: string[];
}

/** Prompts of a split scene: every zone slot's entries in its zone group, then the Shared beds; `only` limits both. */
export function zonedScenePrompts(
  sc: Pick<ScenarioConfig, 'zoneRuns' | 'sharedBeds'>,
  only?: ZonedPromptScope,
): TextPromptResult[] {
  const runs = (sc.zoneRuns ?? []).filter((run) => !only || only.groupIds.includes(run.groupId));
  const beds = (sc.sharedBeds?.beds ?? []).filter((bed) => !only || only.bedIds.includes(bed.id));
  return [...runs.flatMap((run) => scenarioSourcePrompts(run, run.groupId)), ...sharedBedPrompts(beds)];
}

/** The sound-card fields that tell which zone or bed of a split scene already has its card. */
interface ZonedSceneCard {
  prompt: string;
  display_name?: string;
  sceneGroupId?: string;
}

/** A bed card is matched like `setSoundConfigsFromPrompts` matches a re-sent prompt: same text and name. */
function holdsBed(card: ZonedSceneCard, bed: SharedBed): boolean {
  const [prompt] = sharedBedPrompts([bed]);
  return card.prompt.trim().toLowerCase() === prompt.text.trim().toLowerCase()
    && (card.display_name || '') === (prompt.displayName || '');
}

/**
 * What a split scene still has to send to sound generation, given its current sound cards: the zones whose results
 * give prompts but that have no card in their group (a zone that failed in the first pass, then resumed), and the
 * beds no card holds. Null when nothing is missing, so existing cards are never sent (and reset) twice.
 */
export function missingZonedPromptScope(
  sc: Pick<ScenarioConfig, 'zoneRuns' | 'sharedBeds'>,
  sceneCards: ReadonlyArray<ZonedSceneCard>,
): ZonedPromptScope | null {
  const groupIds = (sc.zoneRuns ?? [])
    .filter((run) => scenarioSourcePrompts(run, run.groupId).length > 0)
    .filter((run) => !sceneCards.some((card) => card.sceneGroupId === run.groupId))
    .map((run) => run.groupId);
  const bedIds = (sc.sharedBeds?.beds ?? []).filter((bed) => !sceneCards.some((card) => holdsBed(card, bed))).map((bed) => bed.id);
  return groupIds.length > 0 || bedIds.length > 0 ? { groupIds, bedIds } : null;
}
