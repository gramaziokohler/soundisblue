'use client';

/** Hook that opens, creates and fills projects: the page's project address, Home's work, and model uploads. */

import { useCallback, useState } from 'react';
import { discoverRunningWorkspaceJobs, reconcileFinishedSimulations } from '@/hooks/useJobRecovery';
import { homeStageHasWork } from '@/hooks/useHomeStageHasWork';
import { useProjectEvents } from '@/hooks/useProjectEvents';
import { adoptHomeStage, openSavedProject, projectIdFromUrl, projectUrl } from '@/lib/project/open-project';
import { resetUndoAfterLoad, type MutableFlag } from '@/lib/project/scene-restore';
import type { SceneSaver } from '@/lib/project/scene-saver';
import { uploadProblem } from '@/lib/project/upload-problem';
import { apiService } from '@/services/api';
import { notifyError, selectIsUploading, useModelStore } from '@/store';
import type { ProjectInfo } from '@/types';
import { LOCAL_PROJECT } from '@/utils/constants';
import { captureHomeElements, mergeHomeElements, type HomeElementsSnapshot } from '@/utils/home-elements-import';

/** What to do with the work on the Home stage when another project is opened. */
type HomeWorkChoice =
  | { kind: 'import' }
  | { kind: 'save'; name: string }
  | { kind: 'discard' }
  | { kind: 'cancel' };

interface ProjectSessionOptions {
  saver: SceneSaver;
  flushBeforeLeaving: () => Promise<boolean>;
  suppressOrchestrateBakeRef: MutableFlag;
  /** A project was opened in this page. */
  onSceneReplaced: (project: ProjectInfo) => void;
  /** The Home stage's cards were added to the project that was opened. */
  onHomeWorkImported: () => void;
}

interface ProjectSession {
  state: {
    /** The page's project is being read; the sandbox room must not show up meanwhile. */
    isOpening: boolean;
    /** Home holds work and this project was asked for: the user decides (`resolveHomeWork`). */
    pendingOpen: { project: ProjectInfo; home: HomeElementsSnapshot } | null;
    /** A project is being created or filled. */
    isBusy: boolean;
  };
  methods: {
    /** Open the project of the page's address. False: this is Home, or the project could not be opened. */
    openFromUrl: () => Promise<boolean>;
    openProject: (project: ProjectInfo) => Promise<void>;
    resolveHomeWork: (choice: HomeWorkChoice) => Promise<void>;
    createEmptyProject: (name: string) => Promise<void>;
    /** Save the Home stage as a new project, which is then the open one. */
    saveHomeAsProject: (name: string) => Promise<void>;
    /** A new version of the open project's model, or, on Home, a new project that takes the stage along. */
    uploadModel: (file: File) => Promise<void>;
    /** Make a new project from a project file, then open it. */
    importProject: (file: File) => Promise<void>;
    /** Go to Home because the open project was deleted. */
    leaveDeletedProject: () => void;
  };
}

function reportFailure(text: string, error: unknown): void {
  notifyError(`${text}: ${error instanceof Error ? error.message : String(error)}`, 'error');
}

/** Mount once, in `page.tsx`. Another project is opened by loading its address: nothing of this page stays. */
export function useProjectSession({
  saver, flushBeforeLeaving, suppressOrchestrateBakeRef, onSceneReplaced, onHomeWorkImported,
}: ProjectSessionOptions): ProjectSession {
  const [isOpening, setIsOpening] = useState(false);
  const [isBusy, setIsBusy] = useState(false);
  const [pendingOpen, setPendingOpen] = useState<ProjectSession['state']['pendingOpen']>(null);
  useProjectEvents();

  const openHere = useCallback(
    async (projectId: string) => {
      const opened = await openSavedProject(projectId, saver, suppressOrchestrateBakeRef);
      if (opened.missingAudio.length > 0) {
        notifyError(`${opened.missingAudio.length} ${LOCAL_PROJECT.MISSING_AUDIO}`, 'warning');
      }
      onSceneReplaced(opened.project);
    },
    [saver, suppressOrchestrateBakeRef, onSceneReplaced],
  );

  const openFromUrl = useCallback(async () => {
    const projectId = projectIdFromUrl();
    if (!projectId) return false;
    setIsOpening(true);
    try {
      await openHere(projectId);
      return true;
    } catch (error) {
      reportFailure(LOCAL_PROJECT.OPEN_FAILED, error);
      return false;
    } finally {
      setIsOpening(false);
    }
  }, [openHere]);

  const openProject = useCallback(
    async (project: ProjectInfo) => {
      if (!useModelStore.getState().project && homeStageHasWork()) {
        setPendingOpen({ project, home: captureHomeElements() });
        return;
      }
      // Should this fail, the browser still asks before it leaves unsaved changes behind.
      await flushBeforeLeaving();
      window.location.assign(projectUrl(project.project_id));
    },
    [flushBeforeLeaving],
  );

  /** Run one change of projects; a failure leaves the page as it is. */
  const exclusively = useCallback(async (failure: string, work: () => Promise<void>) => {
    setIsBusy(true);
    try {
      await work();
    } catch (error) {
      reportFailure(failure, error);
    } finally {
      setIsBusy(false);
    }
  }, []);

  const saveHomeAsProject = useCallback(
    (name: string) =>
      exclusively(LOCAL_PROJECT.CREATE_FAILED, async () => {
        await adoptHomeStage(await apiService.createProject(name), saver);
      }),
    [exclusively, saver],
  );

  const resolveHomeWork = useCallback(
    async (choice: HomeWorkChoice) => {
      if (!pendingOpen) return;
      const { project, home } = pendingOpen;
      setPendingOpen(null);
      const address = projectUrl(project.project_id);
      if (choice.kind === 'discard') {
        window.location.assign(address);
      } else if (choice.kind === 'save') {
        await exclusively(LOCAL_PROJECT.CREATE_FAILED, async () => {
          await adoptHomeStage(await apiService.createProject(choice.name), saver);
          if (!saver.hasUnsavedChanges()) window.location.assign(address);
        });
      } else if (choice.kind === 'import') {
        await exclusively(LOCAL_PROJECT.OPEN_FAILED, async () => {
          await openHere(project.project_id);
          window.history.replaceState(null, '', address);
          mergeHomeElements(home, suppressOrchestrateBakeRef);
          onHomeWorkImported();
          resetUndoAfterLoad();
          await saver.save();
          // Jobs of this project that another tab or an earlier visit started.
          await discoverRunningWorkspaceJobs();
          await reconcileFinishedSimulations();
        });
      }
    },
    [pendingOpen, exclusively, saver, openHere, suppressOrchestrateBakeRef, onHomeWorkImported],
  );

  const createEmptyProject = useCallback(
    (name: string) =>
      exclusively(LOCAL_PROJECT.CREATE_FAILED, async () => openProject(await apiService.createProject(name))),
    [exclusively, openProject],
  );

  const uploadModel = useCallback(
    async (file: File) => {
      const model = useModelStore.getState();
      if (selectIsUploading(model)) return;
      const openId = model.project?.project_id;
      const result = await model.uploadModel(file, openId);
      if (!result) {
        const problem = uploadProblem(useModelStore.getState().upload);
        if (problem) notifyError(problem, 'error');
        return;
      }
      if (openId) return; // its viewer follows the new version
      if (useModelStore.getState().project) {
        // Another project was opened during the upload: the new one waits in the list.
        notifyError(`“${file.name}” ${LOCAL_PROJECT.ADDED_TO_LIST}`, 'info');
        return;
      }
      await exclusively(LOCAL_PROJECT.OPEN_FAILED, async () => {
        const project = (await apiService.listProjects()).find((p) => p.project_id === result.project_id);
        if (!project) throw new Error(LOCAL_PROJECT.NOT_FOUND);
        await adoptHomeStage(project, saver);
      });
    },
    [exclusively, saver],
  );

  const importProject = useCallback(
    async (file: File) => {
      const model = useModelStore.getState();
      if (selectIsUploading(model)) return;
      const openId = model.project?.project_id;
      const result = await model.importProject(file);
      if (!result) {
        const problem = uploadProblem(useModelStore.getState().upload);
        if (problem) notifyError(problem, 'error');
        return;
      }
      if (useModelStore.getState().project?.project_id !== openId) {
        // Another project was opened during the import: the new one waits in the list.
        notifyError(`“${file.name}” ${LOCAL_PROJECT.ADDED_TO_LIST}`, 'info');
        return;
      }
      await exclusively(LOCAL_PROJECT.OPEN_FAILED, async () => {
        const project = (await apiService.listProjects()).find((p) => p.project_id === result.project_id);
        if (!project) throw new Error(LOCAL_PROJECT.NOT_FOUND);
        await openProject(project);
      });
    },
    [exclusively, openProject],
  );

  const leaveDeletedProject = useCallback(() => {
    saver.close();
    window.location.assign('/');
  }, [saver]);

  return {
    state: { isOpening, pendingOpen, isBusy },
    methods: {
      openFromUrl, openProject, resolveHomeWork, createEmptyProject, saveHomeAsProject, uploadModel, importProject,
      leaveDeletedProject,
    },
  };
}
