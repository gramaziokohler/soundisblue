/**
 * Scene scope, zones and sound groups: shapes shared with the backend (snake_case on purpose: the same JSON
 * goes to `/api/scenarist` and is saved on the scene card).
 */

/** A zone of the model: a world XY polygon (Z-up, metres) between two heights. */
export interface ZoneOutline {
  polygon: [number, number][];
  z_min: number;
  z_max: number;
}

/** The scope saved on a scene card: picked objects and the drawn area as a world outline. */
export interface SceneCardScope {
  objectIds: string[];
  area: ZoneOutline | null;
}

/** Where the scene's reference photo was taken from: a listener's position and view (Z-up, unit forward). */
export interface SceneViewpointPayload {
  listener_name: string;
  position: [number, number, number];
  forward: [number, number, number];
  focal_length_mm: number | null;
}

export type SceneGroupKind = 'shared' | 'zone' | 'custom';

/**
 * A sound group of a scene card. The Shared group (`SHARED_SCENE_GROUP_ID`) is implicit and always first;
 * a scene card stores only its zone and custom groups (`AnalysisBaseConfig.sceneGroups`).
 */
export interface SceneGroup {
  id: string;
  name: string;
  kind: SceneGroupKind;
  zone?: { area: ZoneOutline; objectIds: string[]; peopleShare: number | null };
}

/** One zone of a space split into several scenes (`SceneZoneContext` on the backend; `index` counts from 0). */
interface SceneZoneContextPayload {
  title: string;
  index: number;
  count: number;
  /** Share (0-1) of the whole space's people in this zone; null = unknown. */
  people_share: number | null;
  other_titles: string[];
}

/** `scope` of the `/api/scenarist` body (`SceneScopeRequest` on the backend). */
export interface ScenaristScopePayload {
  focus_ids: string[];
  area: ZoneOutline | null;
  viewpoint: SceneViewpointPayload | null;
  /** Set for a zone run of a split scene (utils/sceneZones.ts `zoneScenaristScope`). */
  zone: SceneZoneContextPayload | null;
}
