/**
 * Project exports started from the project list, by project id. Kept outside the list so an export goes
 * on, and stays visible, when the dialog is closed. Not persisted: a refresh forgets a running export.
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { downloadFromUrl, exportProjectFile, type ProjectExportStatus } from '@/lib/project/export-project';
import { apiService } from '@/services/api';

interface ProjectExport {
  phase: 'running' | 'done' | 'error';
  /** Null until the job is queued. */
  status: ProjectExportStatus | null;
  error: string | null;
  /** Files that are not in the exported file; set in `done`. */
  skipped: { count: number; names: string[] } | null;
}

interface ProjectExportState {
  exports: Record<string, ProjectExport>;
  /** Ignored while this project is being exported. `flushSave`: see `exportProjectFile`. */
  exportProject: (projectId: string, flushSave?: () => Promise<number | null>) => Promise<void>;
  dismissExport: (projectId: string) => void;
}

const RUNNING: ProjectExport = { phase: 'running', status: null, error: null, skipped: null };

export const useProjectExportStore = create<ProjectExportState>()(
  devtools(
    (set, get) => {
      /** Null removes the entry. */
      const put = (projectId: string, entry: ProjectExport | null, action: string) => {
        const exports = { ...get().exports };
        if (entry) exports[projectId] = entry;
        else delete exports[projectId];
        set({ exports }, false, action);
      };

      return {
        exports: {},

        exportProject: async (projectId, flushSave) => {
          if (get().exports[projectId]?.phase === 'running') return;
          put(projectId, RUNNING, 'projectExport/start');
          try {
            const result = await exportProjectFile(apiService, projectId, {
              flushSave,
              download: downloadFromUrl,
              onStatus: ({ progress, status_text, queue_position, queue_total }) =>
                put(
                  projectId,
                  { ...RUNNING, status: { progress, status_text, queue_position, queue_total } },
                  'projectExport/progress',
                ),
            });
            const done: ProjectExport | null = result.n_skipped > 0
              ? { ...RUNNING, phase: 'done', skipped: { count: result.n_skipped, names: result.skipped } }
              : null;
            put(projectId, done, 'projectExport/done');
          } catch (error) {
            const reason = error instanceof Error ? error.message : String(error);
            put(projectId, { ...RUNNING, phase: 'error', error: reason }, 'projectExport/error');
          }
        },

        dismissExport: (projectId) => put(projectId, null, 'projectExport/dismiss'),
      };
    },
    { name: 'projectExportStore' },
  ),
);
