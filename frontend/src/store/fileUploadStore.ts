/**
 * File Upload Store
 *
 * The file picked in the sidebar. Models are uploaded by modelStore, not here: nothing writes
 * `geometryData`, `geometryBounds` and `scaleForSounds` any more, so their readers get the initial values.
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type { MeshGeometry } from '@/types';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function is3DModelFile(filename: string) {
  return /\.(ifc|3dm|obj)$/i.test(filename);
}

function isAudioFile(filename: string) {
  return /\.(wav|mp3|flac|ogg|m4a|aac)$/i.test(filename);
}

// ─── State ────────────────────────────────────────────────────────────────────

export interface FileUploadStoreState {
  // ── Files ──────────────────────────────────────────────────────────────────
  modelFile: File | null;
  audioFile: File | null;
  geometryData: MeshGeometry | null;
  uploadError: string | null;
  isDragging: boolean;
  modelEntities: any[];
  geometryBounds: { min: [number, number, number]; max: [number, number, number] } | null;
  scaleForSounds: number;

  // ── File selection ─────────────────────────────────────────────────────────
  /** Call from an <input onChange> handler */
  handleFileChange: (e: React.ChangeEvent<HTMLInputElement>) => void;
  /** Call from onDragOver / onDrop area */
  handleDragOver: (e: React.DragEvent<HTMLDivElement>) => void;
  handleDragLeave: (e: React.DragEvent<HTMLDivElement>) => void;
  handleDrop: (e: React.DragEvent<HTMLDivElement>) => void;
}

export const useFileUploadStore = create<FileUploadStoreState>()(
  devtools(
    (set) => ({
      // ── Initial state ──
      modelFile: null,
      audioFile: null,
      geometryData: null,
      uploadError: null,
      isDragging: false,
      modelEntities: [],
      geometryBounds: null,
      scaleForSounds: 1.0,

      // ── File selection ─────────────────────────────────────────────────────
      handleFileChange: (e) => {
        const file = e.target.files?.[0];
        if (!file) return;
        if (is3DModelFile(file.name)) {
          set(
            { modelFile: file, modelEntities: [], geometryData: null, uploadError: null },
            false,
            'fileUpload/selectModelFile',
          );
        } else if (isAudioFile(file.name)) {
          set({ audioFile: file, uploadError: null }, false, 'fileUpload/selectAudioFile');
        } else {
          set(
            { uploadError: 'Invalid file type. Please upload .ifc, .3dm, .wav, or .mp3 files.' },
            false,
            'fileUpload/invalidFileType',
          );
        }
      },

      handleDragOver: (e) => {
        e.preventDefault();
        e.stopPropagation();
        set({ isDragging: true }, false, 'fileUpload/dragOver');
      },

      handleDragLeave: (e) => {
        e.preventDefault();
        e.stopPropagation();
        set({ isDragging: false }, false, 'fileUpload/dragLeave');
      },

      handleDrop: (e) => {
        e.preventDefault();
        e.stopPropagation();
        const file = e.dataTransfer.files?.[0];
        set({ isDragging: false }, false, 'fileUpload/drop');
        if (!file) return;
        if (is3DModelFile(file.name)) {
          set(
            { modelFile: file, modelEntities: [], geometryData: null, uploadError: null },
            false,
            'fileUpload/dropModelFile',
          );
        } else if (isAudioFile(file.name)) {
          set({ audioFile: file, uploadError: null }, false, 'fileUpload/dropAudioFile');
        } else {
          set(
            { uploadError: 'Invalid file type. Please upload .ifc, .3dm, .wav, or .mp3 files.' },
            false,
            'fileUpload/dropInvalidType',
          );
        }
      },

    }),
    { name: 'fileUploadStore' },
  ),
);
