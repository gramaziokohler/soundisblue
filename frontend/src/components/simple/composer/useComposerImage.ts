'use client';

/** Hook that takes the composer's reference image from a file picker, a drop or a paste (and routes dropped recordings elsewhere). */

import { useRef, useState, type ChangeEvent, type ClipboardEvent, type DragEvent } from 'react';
import { isAudioFile } from '@/lib/audio/utils/audio-upload';
import type { SceneWorkflowOptions } from '@/types/sceneWorkflow';
import { SIMPLE_MODE } from '@/utils/constants';
import { blobToDataUrl } from '@/utils/dataUrl';

type ComposerImage = NonNullable<SceneWorkflowOptions['image']>;

/** Files the composer accepts as a reference image (SIMPLE_MODE.IMAGE_ACCEPT). */
const IMAGE_TYPES = SIMPLE_MODE.IMAGE_ACCEPT.split(',');
const isImageFile = (file: File) => IMAGE_TYPES.includes(file.type);
const hasDraggedFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes('Files');

/**
 * Reference image intake of the composer. A picture grounds the scenario; a new one starts with no point of view
 * (the listener it was taken from is chosen again in the image chip). Drag events stop here: on the Home stage a
 * window-level drop listener would otherwise take the image for a 3D model upload.
 *
 * Usage:
 * ```tsx
 * const image = useComposerImage({ onImage: (i) => patch({ image: i }), onAudioFiles, onAttached: focusInput });
 * <div {...image.dropProps}>…<input type="file" ref={image.fileRef} onChange={image.handleFileInput} /></div>
 * ```
 */
export function useComposerImage({
  onImage,
  onAudioFiles,
  onAttached,
}: {
  onImage: (image: ComposerImage) => void;
  /** Recordings dropped on the composer (they become sound sources); without it audio drops are ignored. */
  onAudioFiles?: (files: File[]) => void;
  /** Called once a picture is attached (e.g. to give the prompt box focus back). */
  onAttached?: () => void;
}) {
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);

  const attachImage = async (file: File) => {
    if (!isImageFile(file)) return;
    const dataUrl = await blobToDataUrl(file);
    onImage({ name: file.name, dataUrl, viewpointListenerId: null });
    onAttached?.();
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void attachImage(file);
  };

  const onDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  };

  const onDragEnterLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.stopPropagation();
    // Moving onto a child of the composer is not leaving the composer.
    if (e.type === 'dragleave' && e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOver(e.type === 'dragenter');
  };

  const onDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    // Recordings dropped here become sound sources (single source mode).
    const audioFiles = files.filter(isAudioFile);
    if (audioFiles.length > 0 && onAudioFiles) {
      onAudioFiles(audioFiles);
      return;
    }
    const file = files.find(isImageFile);
    if (file) void attachImage(file);
  };

  const handlePaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const file = Array.from(e.clipboardData.files).find(isImageFile);
    if (!file) return; // plain text pastes as usual
    e.preventDefault();
    void attachImage(file);
  };

  return {
    fileRef,
    dragOver,
    handleFileInput,
    handlePaste,
    openFilePicker: () => fileRef.current?.click(),
    dropProps: { onDragEnter: onDragEnterLeave, onDragLeave: onDragEnterLeave, onDragOver, onDrop },
  };
}
