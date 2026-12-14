'use client';

/**
 * Hook that opens the project named by `?project=` and keeps it up to date with the server.
 *
 * SEAM for step S2.5 of the local-models plan: this opens the model only. The saved scene, the panel
 * layout, Home and autosave follow there, when `page.tsx` gets its real `?project=` bootstrap.
 */

import { useEffect, useState } from 'react';
import { useProjectEvents } from '@/hooks/useProjectEvents';
import { apiService } from '@/services/api';
import { notifyError, useModelStore } from '@/store';
import { isShareViewActive } from '@/store/shareViewStore';
import { LOCAL_PROJECT } from '@/utils/constants';

interface ProjectFromUrl {
  /** True while the project is being looked up; never read from the URL during render (hydration). */
  state: { isOpening: boolean };
}

/** Mount once, in `page.tsx`. */
export function useProjectFromUrl(): ProjectFromUrl {
  const [isOpening, setIsOpening] = useState(false);
  useProjectEvents();

  useEffect(() => {
    const projectId = new URLSearchParams(window.location.search).get(LOCAL_PROJECT.QUERY_PARAM);
    if (!projectId || isShareViewActive()) return;
    let isCurrent = true;
    setIsOpening(true);
    apiService
      .listProjects()
      .then((projects) => {
        if (!isCurrent) return;
        const project = projects.find((p) => p.project_id === projectId);
        if (project) useModelStore.getState().openProject(project);
        else notifyError(LOCAL_PROJECT.NOT_FOUND, 'error');
      })
      .catch((error: unknown) => {
        if (!isCurrent) return;
        const reason = error instanceof Error ? error.message : String(error);
        notifyError(`${LOCAL_PROJECT.OPEN_FAILED}: ${reason}`, 'error');
      })
      .finally(() => {
        if (isCurrent) setIsOpening(false);
      });
    return () => {
      isCurrent = false;
    };
  }, []);

  return { state: { isOpening } };
}
