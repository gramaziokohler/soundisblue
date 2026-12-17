/**
 * The user's model storage: what uses it, what is selected for deletion in the storage dialog, and how much that
 * frees. The freed bytes always come from the server (`dry_run`), because versions share meshes. Not persisted.
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import {
  EMPTY_SELECTION,
  isEmptySelection,
  pruneSelection,
  toggleProject,
  toggleVersion,
  type StorageSelection,
} from '@/lib/project/storage-selection';
import { apiService } from '@/services/api';
import { useModelStore } from '@/store/modelStore';
import { isGuestActive } from '@/store/guestStore';
import { isShareViewActive } from '@/store/shareViewStore';
import type { StorageUsageResponse } from '@/types';

interface StorageState {
  usage: StorageUsageResponse | null;
  isLoading: boolean;
  loadError: string | null;
  selection: StorageSelection;
  /** Bytes the selection frees; null while the server works it out, and when it refused. */
  freedBytes: number | null;
  /** Why the server refused the preview or the deletion. */
  selectionError: string | null;
  isDeleting: boolean;

  load: () => Promise<void>;
  /** Read the usage again after a change, if anybody has asked for it yet. */
  refresh: () => void;
  toggleProject: (projectId: string) => void;
  toggleVersion: (projectId: string, version: number) => void;
  clearSelection: () => void;
  /** Delete the selection; resolves with what was deleted, or null when it was refused. */
  deleteSelection: () => Promise<StorageSelection | null>;
}

const NOTHING_SELECTED = { selection: EMPTY_SELECTION, freedBytes: 0, selectionError: null };

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Numbers of the latest requests: the late answer of an older one is dropped. */
let loadRequest = 0;
let previewRequest = 0;

export const useStorageStore = create<StorageState>()(
  devtools(
    (set, get) => {
      const select = async (selection: StorageSelection) => {
        if (get().isDeleting) return;
        const request = ++previewRequest;
        if (isEmptySelection(selection)) {
          set(NOTHING_SELECTED, false, 'storage/clearSelection');
          return;
        }
        set({ selection, freedBytes: null, selectionError: null }, false, 'storage/select');
        try {
          const { freed_bytes } = await apiService.freeStorage({ ...selection, dry_run: true });
          if (request === previewRequest) set({ freedBytes: freed_bytes }, false, 'storage/preview');
        } catch (error) {
          if (request !== previewRequest) return;
          set({ selectionError: messageOf(error) }, false, 'storage/previewError');
          void get().load(); // the list may be out of date: a version went, or a simulation started on one
        }
      };

      return {
        usage: null,
        isLoading: false,
        loadError: null,
        ...NOTHING_SELECTED,
        isDeleting: false,

        load: async () => {
          if (isShareViewActive() || isGuestActive()) return; // the storage is the owner's
          const request = ++loadRequest;
          set({ isLoading: true }, false, 'storage/load');
          try {
            const usage = await apiService.getStorageUsage();
            if (request !== loadRequest) return;
            set({ usage, isLoading: false, loadError: null }, false, 'storage/loaded');
            const { project, upload } = useModelStore.getState();
            const { selection } = get();
            const kept = pruneSelection(selection, usage, { openProjectId: project?.project_id ?? null, upload });
            if (kept !== selection) void select(kept);
          } catch (error) {
            if (request === loadRequest) set({ isLoading: false, loadError: messageOf(error) }, false, 'storage/loadError');
          }
        },

        refresh: () => {
          const { usage, isLoading } = get();
          if (usage || isLoading) void get().load();
        },

        toggleProject: (projectId) => void select(toggleProject(get().selection, projectId)),
        toggleVersion: (projectId, version) => void select(toggleVersion(get().selection, projectId, version)),
        clearSelection: () => void select(EMPTY_SELECTION),

        deleteSelection: async () => {
          const { selection, isDeleting } = get();
          if (isDeleting || isEmptySelection(selection)) return null;
          previewRequest++;
          set({ isDeleting: true, selectionError: null }, false, 'storage/delete');
          try {
            await apiService.freeStorage({ ...selection, dry_run: false });
            set({ ...NOTHING_SELECTED, isDeleting: false }, false, 'storage/deleted');
            return selection;
          } catch (error) {
            set({ isDeleting: false, selectionError: messageOf(error) }, false, 'storage/deleteError');
            return null;
          } finally {
            void get().load(); // not awaited: the page must leave a deleted project at once
          }
        },
      };
    },
    { name: 'storageStore' },
  ),
);

// The usage follows the models: an import into another project, or a changed version list of the open one (a new
// version, a restored or a deleted one, whichever tab it came from).
useModelStore.subscribe((state, previous) => {
  const { upload, project, versions, versionsStatus } = state;
  const importedElsewhere =
    upload?.phase === 'committed' && previous.upload?.phase !== 'committed' && upload.projectId !== project?.project_id;
  const listChanged = versionsStatus === 'ready' && versions !== previous.versions;
  if (importedElsewhere || listChanged) useStorageStore.getState().refresh();
});
