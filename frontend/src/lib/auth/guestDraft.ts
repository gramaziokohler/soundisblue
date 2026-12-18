/**
 * What a signed-out visitor typed in the scene composer, kept in sessionStorage so that it is still there after the trip
 * through sign-up: the composer saves it while the visitor is a guest, and takes it back once per page load
 * (`takeGuestDraft`). The picture (and its point of view), the models, the scope (picked objects or a drawn area: they
 * need a model), the space typology (same) and the re-analysis flag are never kept; the stored text is read as untrusted: a wrong type or an unknown value is dropped,
 * numbers are held to the range the composer's controls accept.
 */

import type { SceneWorkflowOptions } from '@/types/sceneWorkflow';
import {
  AUTH,
  FOLEY_SOUND_DETAIL_OPTIONS,
  SCENARIO_TIMELINE,
  SCENE_LIVELINESS_OPTIONS,
  SIMPLE_MODE,
} from '@/utils/constants';
import { MS_PER_SECOND } from '@/utils/sceneWorkflow';

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

type DraftOptions = Pick<
  SceneWorkflowOptions,
  'includeSpeech' | 'durationMs' | 'likeliness' | 'soundDetail' | 'liveliness' | 'speechLanguage'
>;

export interface GuestDraft {
  prompt: string;
  options: Partial<DraftOptions>;
}

export function draftOf(prompt: string, options: SceneWorkflowOptions): GuestDraft {
  const { includeSpeech, durationMs, likeliness, soundDetail, liveliness, speechLanguage } = options;
  return { prompt, options: { includeSpeech, durationMs, likeliness, soundDetail, liveliness, speechLanguage } };
}

export function saveGuestDraft(storage: DraftStorage, draft: GuestDraft): void {
  try {
    storage.setItem(AUTH.GUEST_DRAFT_STORAGE_KEY, JSON.stringify(draft));
  } catch {
    // Storage refused (private mode, quota): the visitor retypes after signing up.
  }
}

export function clearGuestDraft(storage: DraftStorage): void {
  try {
    storage.removeItem(AUTH.GUEST_DRAFT_STORAGE_KEY);
  } catch {
    // Nothing to clear in a browser that refuses storage.
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const SOUND_DETAILS: readonly string[] = FOLEY_SOUND_DETAIL_OPTIONS.map((o) => o.value);
const LIVELINESS: readonly string[] = SCENE_LIVELINESS_OPTIONS.map((o) => o.value);

/** The valid options of stored text, each checked on its own. */
function validOptions(raw: unknown): Partial<DraftOptions> {
  if (!isRecord(raw)) return {};
  const options: Partial<DraftOptions> = {};
  if (typeof raw.includeSpeech === 'boolean') options.includeSpeech = raw.includeSpeech;
  if (typeof raw.durationMs === 'number' && Number.isFinite(raw.durationMs)) {
    options.durationMs = clamp(raw.durationMs, SCENARIO_TIMELINE.MIN_SECONDS * MS_PER_SECOND, SCENARIO_TIMELINE.MAX_SECONDS * MS_PER_SECOND);
  }
  if (typeof raw.likeliness === 'number' && Number.isFinite(raw.likeliness)) {
    options.likeliness = clamp(Math.round(raw.likeliness), SIMPLE_MODE.SCENARIO_LIKELINESS_MIN, SIMPLE_MODE.SCENARIO_LIKELINESS_MAX);
  }
  if (typeof raw.soundDetail === 'string' && SOUND_DETAILS.includes(raw.soundDetail)) {
    options.soundDetail = raw.soundDetail as DraftOptions['soundDetail']; // checked against the option list above
  }
  if (typeof raw.liveliness === 'string' && LIVELINESS.includes(raw.liveliness)) {
    options.liveliness = raw.liveliness as DraftOptions['liveliness']; // checked against the option list above
  }
  if (typeof raw.speechLanguage === 'string') {
    options.speechLanguage = raw.speechLanguage.trim().slice(0, AUTH.GUEST_DRAFT_MAX_TEXT_CHARS);
  }
  return options;
}

/** The saved draft, or null when there is none or it is not one. */
export function readGuestDraft(storage: DraftStorage): GuestDraft | null {
  let parsed: unknown;
  try {
    const text = storage.getItem(AUTH.GUEST_DRAFT_STORAGE_KEY);
    if (text === null) return null;
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || typeof parsed.prompt !== 'string') return null;
  return { prompt: parsed.prompt.slice(0, SIMPLE_MODE.COMPOSER_MAX_PROMPT), options: validOptions(parsed.options) };
}

/** The composer's defaults with the draft's options over them. */
export function applyDraftOptions(defaults: SceneWorkflowOptions, draft: GuestDraft | null): SceneWorkflowOptions {
  return draft ? { ...defaults, ...draft.options } : defaults;
}

/**
 * A taker that gives the saved draft to its first caller only, and removes it from the storage: a second composer that
 * mounts in the same commit, or React strict mode's second pass, gets nothing, so the draft is restored once per page
 * load. The storage getter returns null where there is none (the server).
 */
export function createGuestDraftTaker(storage: () => DraftStorage | null): () => GuestDraft | null {
  let spent = false;
  return () => {
    if (spent) return null;
    spent = true;
    const store = storage();
    if (!store) return null;
    const draft = readGuestDraft(store);
    clearGuestDraft(store);
    return draft;
  };
}

/** The page's one taker (module state lives as long as the page does: a new page load restores again). */
export const takeGuestDraft = createGuestDraftTaker(() => (typeof window === 'undefined' ? null : window.sessionStorage));
