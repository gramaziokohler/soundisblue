/**
 * Crowd murmur bed — fills a social scene with the people who are present but
 * have no lines.
 *
 * The speech agent voices the conversations the scenario shows; the rest of the
 * room (other tables, people waiting, a group further away) would still be heard
 * as indistinct voices. The foley agent writes a Text-to-Audio prompt for that
 * sound (foley rule 15); when it gives none, a generic prompt sized to the crowd
 * is used. When a scene with speech has enough silent people for its atmosphere,
 * background entries are appended to the foley result and become generated cards
 * (never a catalogue recording).
 *
 * Level: N silent people at normal vocal effort, as uncorrelated sources,
 * CROWD_BED.PERSON_LEVEL_DBA + 10·log10(N) dB(A) at 1 m. It is split over up to
 * CROWD_BED.MAX_POINTS positioned points spread over the speakers' places (the crowd is
 * where the people are), each at −10·log10(points), so their energy sum is the crowd.
 */

import type {
  FoleyResult, FoleySoundEvent, ScenarioItem, SceneLiveliness, SpeechResult,
} from '@/types/analysis';
import { CROWD_BED, DEFAULT_SCENE_LIVELINESS, SCENE_LIVELINESS_OPTIONS, normalizeSoundCategory } from '@/utils/constants';
import { clampLevelDbA } from '@/lib/audio/utils/calibrated-level';

type Point = [number, number, number];
const CROWD_CATEGORY = 'background sound';
/** Room origin at ear height: where a crowd goes when no speaker has a position. */
const FALLBACK_POINT: Point = [0, 0, 1.5];

export interface CrowdBedInput {
  scenario: ScenarioItem | undefined;
  foley: FoleyResult | null | undefined;
  speech: SpeechResult | null | undefined;
  liveliness?: SceneLiveliness;
  /** False when the user turned speech off for this scene. */
  includeSpeech?: boolean;
  /** Silent people, when the caller counts them (a split scene, per zone); default: counted from `scenario` and `speech`. */
  silentPeople?: number;
}

/** People present who have no speaking part (never negative). */
export function silentPeopleCount(scenario: ScenarioItem | undefined, speech: SpeechResult | null | undefined): number {
  const people = scenario?.peopleCount ?? 0;
  const speakers = new Set(
    (speech?.speeches ?? []).map((s) => (s.character || s.id).trim().toLowerCase()).filter(Boolean),
  );
  return Math.max(0, people - speakers.size);
}

/** True for a sound card made from a crowd murmur bed (utils/crowdBed.ts): a background card of that name. */
export function isCrowdBedCard(config: { display_name?: string; category?: string | null }): boolean {
  return normalizeSoundCategory(config.category) === 'background'
    && (config.display_name ?? '').trim().toLowerCase() === CROWD_BED.SOUND_NAME;
}

function isBed(sound: FoleySoundEvent): boolean {
  const cat = (sound.category ?? '').toLowerCase().replace(/[\s-]+/g, '_');
  return cat === 'background' || cat === 'background_sound';
}

/** Crowd level (dB(A) at 1 m) of `silentPeople` people talking at normal effort, in the background band. */
export function crowdLevelDbA(silentPeople: number): number {
  return clampLevelDbA(CROWD_BED.PERSON_LEVEL_DBA + 10 * Math.log10(Math.max(1, silentPeople)), CROWD_CATEGORY);
}

/** The speakers' distinct places, in the order of the speech entries. */
function speakerPlaces(speech: SpeechResult | null | undefined): Point[] {
  const seen = new Set<string>();
  const out: Point[] = [];
  for (const s of speech?.speeches ?? []) {
    const p = s.position;
    if (!Array.isArray(p) || p.length < 3 || !p.slice(0, 3).every(Number.isFinite)) continue;
    const point: Point = [p[0], p[1], p[2]];
    const key = point.join(',');
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(point);
  }
  return out;
}

const distance = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * Up to `count` places spread over `places` (farthest-point sampling): first the place
 * farthest from their centre, then each time the place farthest from those already taken.
 */
function spreadPlaces(places: Point[], count: number): Point[] {
  if (places.length <= count) return places;
  const centre = [0, 1, 2].map((axis) => places.reduce((sum, p) => sum + p[axis], 0) / places.length) as Point;
  const farthestFrom = (taken: Point[]): Point => places.reduce((best, p) => {
    const gap = (q: Point) => Math.min(...taken.map((t) => distance(q, t)));
    return gap(p) > gap(best) ? p : best;
  });
  const out: Point[] = [farthestFrom([centre])];
  while (out.length < count) out.push(farthestFrom(out));
  return out;
}

/**
 * The crowd murmur beds to add to this scene (one per point), or none when no crowd is
 * needed: no speech in the scene, too few silent people for the atmosphere, or the foley
 * agent already added a murmur / chatter bed.
 */
export function buildCrowdBeds({
  scenario, foley, speech, liveliness, includeSpeech, silentPeople,
}: CrowdBedInput): FoleySoundEvent[] {
  if (!scenario || scenario.hasSpeech === false || includeSpeech === false) return [];
  const level = SCENE_LIVELINESS_OPTIONS.find((o) => o.value === (liveliness ?? DEFAULT_SCENE_LIVELINESS))
    ?? SCENE_LIVELINESS_OPTIONS[1];
  const silent = silentPeople ?? silentPeopleCount(scenario, speech);
  if (silent < level.crowdMinSilentPeople) return [];

  const sounds = (foley?.scenarios ?? []).flatMap((s) => s.sound_events);
  const covered = sounds.some((s) => isBed(s) && CROWD_BED.EXISTING_BED_PATTERN.test(`${s.soundName} ${s.description}`));
  if (covered || sounds.some((s) => s.id.startsWith(CROWD_BED.ENTRY_ID_PREFIX))) return [];

  const prompt = foley?.crowd?.prompt?.trim()
    || (silent >= CROWD_BED.LARGE_GROUP_SIZE ? CROWD_BED.LARGE_DESCRIPTION : CROWD_BED.SMALL_DESCRIPTION);
  const places = speakerPlaces(speech);
  const points = places.length ? spreadPlaces(places, Math.min(CROWD_BED.MAX_POINTS, silent)) : [FALLBACK_POINT];
  const pointLevel = crowdLevelDbA(silent) - 10 * Math.log10(points.length);

  return points.map((position, i) => ({
    id: `${CROWD_BED.ENTRY_ID_PREFIX}${i + 1}`,
    soundName: CROWD_BED.SOUND_NAME,
    description: CROWD_BED.POINT_DETAILS[i] ? `${prompt}, ${CROWD_BED.POINT_DETAILS[i]}` : prompt,
    duration: CROWD_BED.DURATION,
    timestamps: ['00:00'],
    category: CROWD_CATEGORY,
    objectsInvolved: [],
    position: [...position],
    levelDbA: Math.round(pointLevel * 10) / 10,
    // Positioned where the people are (played with the Global toggle off).
    spatial: true,
    copyCount: 1,
  }));
}

/**
 * Foley result with the crowd beds appended to its first scenario, plus the
 * selection key that makes them cards (`<scenario title>__<sound name>`, shared by
 * every point), or `null` when no bed is needed.
 */
export function withCrowdBed(input: CrowdBedInput): { foley: FoleyResult; key: string } | null {
  const beds = buildCrowdBeds(input);
  const first = input.foley?.scenarios?.[0];
  if (beds.length === 0 || !input.foley || !first) return null;
  return {
    foley: {
      ...input.foley,
      scenarios: [{ ...first, sound_events: [...first.sound_events, ...beds] }, ...input.foley.scenarios.slice(1)],
    },
    key: `${first.scenario_title}__${CROWD_BED.SOUND_NAME}`,
  };
}
