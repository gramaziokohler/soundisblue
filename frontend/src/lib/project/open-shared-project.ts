/** Opening a share link: the filtered scene into the stores, then the shared project's model. */

import { clearScene, restoreScene, type MutableFlag } from '@/lib/project/scene-restore';
import { apiService } from '@/services/api';
import { useModelStore, useShareViewStore } from '@/store';
import { API_BASE_URL } from '@/utils/constants';

/**
 * Load the project behind a share link. Rejects, with nothing opened, when the link does not exist or was revoked.
 *
 * The scene goes into the stores before the model loads, as in `openSavedProject`. Nothing here saves, and the
 * viewer stays on the latest revision of this moment: visitors have no event stream.
 */
export async function openSharedProject(shareId: string, suppressOrchestrateBakeRef: MutableFlag): Promise<void> {
  const shared = await apiService.loadSharedSoundscape(shareId);
  clearScene();
  useShareViewStore.getState().setLinks(shared.share_config.links ?? []);
  restoreScene(
    shared.soundscape_data, `${API_BASE_URL}${shared.audio_base_url}`, shared.ir_base_url, suppressOrchestrateBakeRef);
  useModelStore.getState().openProject({
    ...shared.project,
    // Only the owner sees these.
    save_revision: 0, import_units: null, import_up_axis: null, model_bytes: 0, created_at: '', updated_at: '',
  });
}
