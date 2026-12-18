'use client';

/** New-scene composer with its mode switch: an AI scene from a prompt, or recordings placed as single sound sources. */

import { useState, type DragEvent } from 'react';
import { ScenePromptComposer, type ScenePromptComposerProps } from './ScenePromptComposer';
import { SourceComposer, type SourceComposerProps } from './SourceComposer';
import { useSourceSelection } from '@/hooks/useSourceSelection';
import { isAudioFile } from '@/lib/audio/utils/audio-upload';
import { requireAccount } from '@/lib/auth/requireAccount';
import type { ComposerMode } from '@/types/sceneWorkflow';
import { SIMPLE_MODE } from '@/utils/constants';

const MODES: ComposerMode[] = ['scene', 'source'];

export interface SceneComposerProps {
  onSubmit: ScenePromptComposerProps['onSubmit'];
  onSubmitSources: SourceComposerProps['onSubmit'];
  onClose: () => void;
}

/**
 * SceneComposer Component
 *
 * A segmented switch over the two ways to start a scene. Both modes stay
 * mounted, so a prompt typed in "AI scene" survives a look at "Single source".
 * Audio files dropped on either mode are imported as sources and switch to
 * "Single source".
 *
 * Usage:
 * ```tsx
 * <SceneComposer onSubmit={startScene} onSubmitSources={placeSources} onClose={close} />
 * ```
 */
export function SceneComposer({ onSubmit, onSubmitSources, onClose }: SceneComposerProps) {
  const [mode, setMode] = useState<ComposerMode>('scene');
  const [dragOver, setDragOver] = useState(false);
  const sources = useSourceSelection(mode === 'source');

  // The recordings of "Single source" come from the server: a signed-out visitor gets the sign-up prompt instead.
  const chooseMode = (next: ComposerMode) => {
    if (next === 'source' && !requireAccount()) return;
    setMode(next);
  };

  const importFiles = (files: File[]) => {
    if (!requireAccount()) return;
    sources.addFiles(files);
    setMode('source');
  };

  // Drops in "AI scene" are handled by its own composer (images, and audio via onAudioFiles).
  const hasDraggedFiles = (e: DragEvent) => mode === 'source' && Array.from(e.dataTransfer.types).includes('Files');

  const handleDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  };

  const handleDragEnterLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.stopPropagation();
    if (e.type === 'dragleave' && e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setDragOver(e.type === 'dragenter');
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    if (!hasDraggedFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);
    const files = Array.from(e.dataTransfer.files).filter(isAudioFile);
    if (files.length > 0) sources.addFiles(files);
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="bubble-segment" role="tablist" aria-label="Kind of scene">
        {MODES.map((m) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            className={`bubble-segment__option ${mode === m ? 'bubble-segment__option--on' : ''}`}
            onClick={() => chooseMode(m)}
          >
            {SIMPLE_MODE.COMPOSER_MODE_LABELS[m]}
          </button>
        ))}
      </div>
      <div hidden={mode !== 'scene'}>
        <ScenePromptComposer onSubmit={onSubmit} onClose={onClose} onAudioFiles={importFiles} />
      </div>
      {mode === 'source' && (
        <div
          className={dragOver ? 'bubble-composer--drop' : undefined}
          onDragEnter={handleDragEnterLeave}
          onDragLeave={handleDragEnterLeave}
          onDragOver={handleDragOver}
          onDrop={handleDrop}
        >
          <SourceComposer sources={sources} onSubmit={onSubmitSources} onClose={onClose} />
        </div>
      )}
    </div>
  );
}
