/**
 * Public read-only share (`/share/<share_id>`).
 *
 * The designer picks which scenes / simulations / listeners an anonymous viewer
 * sees, and groups them into links: activating one item of a link activates the
 * others. Persisted in `soundscape.json` → `share_config` (backend schemas.py
 * `SoundscapeData.share_config`, filtered by `services/share_service.py`).
 */

import type { ProjectInfo } from './project';
import type { SoundscapeData } from './soundscape';

/** Kinds of item a share can include. */
export type ShareItemKind = 'scene' | 'simulation' | 'listener';

/** One link group: at most one item of each kind, activated together. */
export interface ShareLink {
  id: string;
  sceneId?: string;
  simulationId?: string;
  /** Single listener id or grid listener id. */
  listenerId?: string;
}

export interface ShareConfig {
  sceneIds: string[];
  simulationIds: string[];
  /** Single listener ids and grid listener ids. */
  listenerIds: string[];
  links: ShareLink[];
  /** Designer option: links also apply in the editor. Never sent to share viewers. */
  linksInEditor?: boolean;
}

/** GET /api/public/share/{share_id} — the filtered soundscape for anonymous viewers. */
export interface PublicShareResponse {
  /** `model_revision` is the project's latest; null: it has no model. */
  project: Pick<ProjectInfo, 'project_id' | 'name' | 'model_revision'>;
  soundscape_data: SoundscapeData;
  /** Relative, share-scoped media routes (never `/project-files/<space>/...`). */
  audio_base_url: string;
  ir_base_url: string;
  share_config: ShareConfig;
}

/** Owner view of the project's share link (`/api/projects/{project_id}/share`). */
export interface ShareLinkInfo {
  share_id: string | null;
  created_at: string | null;
}
