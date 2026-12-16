'use client';

/** Hook that saves the open project's scene: autosave on every edit, manual saves, leaving the page, conflicts. */

import { useCallback, useEffect, useMemo, useState } from 'react';
import { buildScenePayload, sceneFingerprint } from '@/lib/project/scene-payload';
import { createMediaSkippedNotice, uploadSceneMedia } from '@/lib/project/scene-media';
import { createSceneSaver, type SceneSaver } from '@/lib/project/scene-saver';
import { apiService } from '@/services/api';
import {
  notifyError,
  useAccountStore,
  useAcousticLayerStore,
  useAcousticsSimulationStore,
  useAnalysisStore,
  useAudioControlsStore,
  useGridListenersStore,
  useModelStore,
  useReceiversStore,
  useShareConfigStore,
  useSoundscapeStore,
  useUIStore,
} from '@/store';
import { SCENE_SAVE } from '@/utils/constants';

/** Every store that holds part of the saved scene. */
const SCENE_STORES = [
  useSoundscapeStore,
  useAudioControlsStore,
  useReceiversStore,
  useGridListenersStore,
  useAcousticsSimulationStore,
  useAnalysisStore,
  useAcousticLayerStore,
  useShareConfigStore,
] as const;

const noticeMediaSkipped = createMediaSkippedNotice(() => notifyError(SCENE_SAVE.MEDIA_SKIPPED, 'warning'));

async function sendScene(projectId: string, baseRevision: number) {
  const { filenames, isComplete, refusal } = await uploadSceneMedia(projectId);
  // The uploads take time: never write what another project holds by now into this one.
  if (useModelStore.getState().project?.project_id !== projectId) throw new Error('The project was closed.');
  const payload = buildScenePayload(filenames);
  const fingerprint = sceneFingerprint(); // of this very moment: later edits are saved by the next save
  const { save_revision, media_skipped } = await apiService.saveScene(projectId, payload, baseRevision);
  noticeMediaSkipped(projectId, media_skipped);
  if (!isComplete) notifyError(refusal ?? SCENE_SAVE.MEDIA_MISSING, 'warning');
  // With a file missing on the server, the scene stays unsaved: the next save tries the file again.
  return { saveRevision: save_revision, fingerprint: isComplete ? fingerprint : null };
}

interface SceneSave {
  state: {
    /** Another tab saved first: nothing is saved until `overwrite`, or until the page loads that version. */
    hasConflict: boolean;
  };
  /** `open` it once a project's scene is in the stores; before that nothing is saved. */
  saver: SceneSaver;
  methods: {
    /** Save what autosave still owes before the page goes elsewhere. False: there are unsaved changes. */
    flushBeforeLeaving: () => Promise<boolean>;
  };
}

/** Mount once, in `page.tsx`. The share view never opens a project, so it never saves. */
export function useSceneSave(): SceneSave {
  const [hasConflict, setHasConflict] = useState(false);

  const saver = useMemo(
    () =>
      createSceneSaver({
        fingerprint: sceneFingerprint,
        send: sendScene,
        isAutosaveOn: () => useUIStore.getState().enableAutoSave,
        onState: (state) => {
          useUIStore.getState().setIsSavingSoundscape(state.isSaving);
          setHasConflict(state.hasConflict);
        },
        onError: (error) => {
          const reason = error instanceof Error ? error.message : String(error);
          notifyError(`${SCENE_SAVE.FAILED}: ${reason}`, 'error');
        },
      }),
    [],
  );

  const flushBeforeLeaving = useCallback(
    async () => !useUIStore.getState().enableAutoSave || saver.flush(),
    [saver],
  );

  // Signing out saves the scene first (accountStore.logout), then stops saving so the browser does not ask
  // "Leave site?" on the way out.
  useEffect(() => {
    useAccountStore.getState().setSceneLeave({ flush: flushBeforeLeaving, release: () => saver.close() });
    return () => useAccountStore.getState().setSceneLeave(null);
  }, [flushBeforeLeaving, saver]);

  useEffect(() => {
    const unsubscribes = SCENE_STORES.map((store) => store.subscribe(() => saver.notifyChange()));

    // Refresh or tab closed: start the save that is due, and ask the browser to confirm while it is not on the
    // server. (A keepalive request is no way out: a scene is larger than their 64 KB.)
    const owesSave = () => useUIStore.getState().enableAutoSave && saver.hasUnsavedChanges();
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!owesSave()) return;
      void saver.save();
      event.preventDefault();
      event.returnValue = '';
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden' && owesSave()) void saver.save();
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      unsubscribes.forEach((unsubscribe) => unsubscribe());
      window.removeEventListener('beforeunload', onBeforeUnload);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [saver]);

  return { state: { hasConflict }, saver, methods: { flushBeforeLeaving } };
}
