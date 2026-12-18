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
  DEFAULT_DBFS,
  LLM_SUGGESTED_INTERVAL_SECONDS,
  MAX_SEED_COPIES,
  SCENE_ZONES,
  TTS_VOICES,
  resolveVoiceForCharacter,
} from '@/utils/constants';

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

/** "-42 dBFS" → -42; the default level when absent. */
function parseSplDbfs(spl: string | undefined): number {
  const match = spl?.match(/(-?\d+(?:\.\d+)?)/);
  return match ? parseFloat(match[1]) : DEFAULT_DBFS;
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
          dbfs: DEFAULT_DBFS,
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
        dbfs: DEFAULT_DBFS,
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
      dbfs: parseSplDbfs(bed.spl),
      duration_seconds: parseDurationSec(bed.duration, FALLBACK_FOLEY_DURATION_S),
      interval_seconds: LLM_SUGGESTED_INTERVAL_SECONDS,
      category: bed.category,
      spatial: false,
    },
  }));
}

/** Prompts of a split scene: every zone slot's entries in its zone group, then the Shared beds. */
export function zonedScenePrompts(sc: Pick<ScenarioConfig, 'zoneRuns' | 'sharedBeds'>): TextPromptResult[] {
  return [
    ...(sc.zoneRuns ?? []).flatMap((run) => scenarioSourcePrompts(run, run.groupId)),
    ...sharedBedPrompts(sc.sharedBeds?.beds ?? []),
  ];
}
