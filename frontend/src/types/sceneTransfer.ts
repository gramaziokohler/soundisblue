/**
 * Send sound scenes from the open project to another project of the same user.
 * Mirrors backend `SendScenesRequest` / `SendScenesResponse` (models/schemas.py).
 */

/** Body of POST /api/projects/{source_project_id}/scene/send-scenes */
export interface SendScenesRequest {
  target_project_id: string;
  /** Usage-card indices of the scenes to copy (`SoundScene.usageIndex`). */
  usage_indices: number[];
  /** False: sounds are re-placed in front of the camera in the target. */
  keep_positions: boolean;
  /** Last save of the source this tab knows (409 when stale). */
  base_revision: number;
}

export interface SendScenesResponse {
  scenes_sent: number;
  sounds_sent: number;
  events_sent: number;
  audio_files_copied: number;
  missing_audio_filenames: string[];
}
