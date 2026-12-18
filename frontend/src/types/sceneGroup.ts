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

/** `scope` of the `/api/scenarist` body (`SceneScopeRequest` on the backend). */
export interface ScenaristScopePayload {
  focus_ids: string[];
  area: ZoneOutline | null;
  viewpoint: SceneViewpointPayload | null;
  zone: null;
}
