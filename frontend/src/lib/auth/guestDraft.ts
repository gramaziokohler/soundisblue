/**
 * What a signed-out visitor typed in the scene composer, kept in sessionStorage so that it is still there after the trip
 * through sign-up: the composer saves it while the visitor is a guest, and restores it (once, then clears it) on the
 * next page of an account. The picture, the models and the re-analysis flag are never kept; the stored text is read as
 * untrusted (a wrong type or an unknown value is dropped).
 */

import type { SceneWorkflowOptions } from '@/types/sceneWorkflow';
import { AUTH, FOLEY_SOUND_DETAIL_OPTIONS, SCENE_LIVELINESS_OPTIONS, SIMPLE_MODE } from '@/utils/constants';

type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

type DraftOptions = Pick<
  SceneWorkflowOptions,
  'includeSpeech' | 'durationMs' | 'likeliness' | 'soundDetail' | 'liveliness' | 'speechLanguage' | 'spaceTypology'
>;

export interface GuestDraft {
  prompt: string;
  options: Partial<DraftOptions>;
}

export function draftOf(prompt: string, options: SceneWorkflowOptions): GuestDraft {
  const { includeSpeech, durationMs, likeliness, soundDetail, liveliness, speechLanguage, spaceTypology } = options;
  return {
    prompt,
    options: { includeSpeech, durationMs, likeliness, soundDetail, liveliness, speechLanguage, spaceTypology },
  };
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

const isPositiveNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

const SOUND_DETAILS: readonly string[] = FOLEY_SOUND_DETAIL_OPTIONS.map((o) => o.value);
const LIVELINESS: readonly string[] = SCENE_LIVELINESS_OPTIONS.map((o) => o.value);

/** The valid options of stored text, each checked on its own. */
function validOptions(raw: unknown): Partial<DraftOptions> {
  if (!isRecord(raw)) return {};
  const options: Partial<DraftOptions> = {};
  if (typeof raw.includeSpeech === 'boolean') options.includeSpeech = raw.includeSpeech;
  if (isPositiveNumber(raw.durationMs)) options.durationMs = raw.durationMs;
  if (isPositiveNumber(raw.likeliness)) options.likeliness = raw.likeliness;
  if (typeof raw.soundDetail === 'string' && SOUND_DETAILS.includes(raw.soundDetail)) {
    options.soundDetail = raw.soundDetail as DraftOptions['soundDetail']; // checked against the option list above
  }
  if (typeof raw.liveliness === 'string' && LIVELINESS.includes(raw.liveliness)) {
    options.liveliness = raw.liveliness as DraftOptions['liveliness']; // checked against the option list above
  }
  if (typeof raw.speechLanguage === 'string') options.speechLanguage = raw.speechLanguage;
  if (typeof raw.spaceTypology === 'string') options.spaceTypology = raw.spaceTypology;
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
