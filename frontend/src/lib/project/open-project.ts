/** Opening a project in this page: its saved scene into the stores, then its model, then saving. */

import { clearScene, restoreScene, type MutableFlag } from '@/lib/project/scene-restore';
import type { SceneSaver } from '@/lib/project/scene-saver';
import { apiService } from '@/services/api';
import { useCardFlowStore, useModelStore, useUIStore } from '@/store';
import type { ProjectInfo } from '@/types';
import { API_BASE_URL, LOCAL_PROJECT } from '@/utils/constants';

/** Page address of a project. */
export function projectUrl(projectId: string): string {
  return `/?${LOCAL_PROJECT.QUERY_PARAM}=${encodeURIComponent(projectId)}`;
}

/** Id of the project this page was opened on; null on Home. Client only: never during render. */
export function projectIdFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get(LOCAL_PROJECT.QUERY_PARAM);
}

/**
 * A link from before projects (`/?model_id=…`, no `?project=`) opens Home: take the model id out of the address.
 * True when there was one, so that the page can say why Home opened. Client only.
 */
export function dropOldModelLink(): boolean {
  const params = new URLSearchParams(window.location.search);
  if (!params.has(LOCAL_PROJECT.OLD_MODEL_QUERY_PARAM) || params.has(LOCAL_PROJECT.QUERY_PARAM)) return false;
  params.delete(LOCAL_PROJECT.OLD_MODEL_QUERY_PARAM);
  const query = params.toString();
  const { pathname, hash } = window.location;
  window.history.replaceState(null, '', `${pathname}${query ? `?${query}` : ''}${hash}`);
  return true;
}

interface OpenedProject {
  project: ProjectInfo;
  /** False for a project nothing was saved in yet. */
  hasScene: boolean;
  missingAudio: string[];
}

/**
 * Load a project and make it the open one. Rejects, with nothing opened and the stores as they were, when
 * the project or its scene cannot be read: opening it empty would let the autosave replace the saved scene.
 *
 * The order matters. The scene goes into the stores before the model loads, because the loaded model moves
 * or releases the sounds linked to its objects. The revision the scene was saved on is announced before the
 * first one is on screen. Saving starts last, when the stores hold exactly what the server has.
 */
export async function openSavedProject(
  projectId: string,
  saver: SceneSaver,
  suppressOrchestrateBakeRef: MutableFlag,
): Promise<OpenedProject> {
  const [projects, loaded, versions] = await Promise.all([
    apiService.listProjects(),
    apiService.loadScene(projectId),
    // Only to check the revision the scene was saved on: without the list, it is taken as it is.
    apiService.getProjectVersions(projectId).catch(() => null),
  ]);
  const project = projects.find((p) => p.project_id === projectId);
  if (!project) throw new Error(LOCAL_PROJECT.NOT_FOUND);
  const scene = loaded.soundscape_data;
  // A deleted version cannot be compared with: the scene then counts as saved on the latest one.
  const savedOn = scene?.model_revision ?? null;
  const baseRevision =
    savedOn !== null && versions && !versions.some((v) => v.revision === savedOn) ? project.model_revision : savedOn;

  saver.close();
  clearScene();
  if (scene) {
    restoreScene(scene, `${API_BASE_URL}${loaded.audio_base_url}`, loaded.ir_base_url, suppressOrchestrateBakeRef);
  } else {
    // The card navigation is persisted in the browser and may be another project's.
    useCardFlowStore.getState().reset();
    useUIStore.getState().setActiveSoundParentIndex(null);
  }

  const model = useModelStore.getState();
  model.openProject(project);
  model.setSessionBaseRevision(projectId, baseRevision);
  saver.open(projectId, loaded.save_revision);
  return { project, hasScene: scene !== null, missingAudio: loaded.missing_audio_filenames };
}

/**
 * Make a project that has no scene yet the open one, with the Home stage as its content. The page keeps
 * running: only its address changes. Resolves when the stage is saved, or could not be.
 */
export async function adoptHomeStage(project: ProjectInfo, saver: SceneSaver): Promise<void> {
  window.history.replaceState(null, '', projectUrl(project.project_id));
  useModelStore.getState().openProject(project);
  saver.open(project.project_id, project.save_revision, { isSaved: false });
  await saver.save();
}
