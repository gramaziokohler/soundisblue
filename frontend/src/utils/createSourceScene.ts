/** Creates a Simple-mode sound scene from recordings (single source mode): one sound source per recording, no generation. */

import { sourceChoiceFile } from '@/lib/audio/anechoic-sounds';
import { loadAudioFile, type AudioUploadResult } from '@/lib/audio/utils/audio-upload';
import {
  beginUndoInteraction,
  endUndoInteraction,
  notifyError,
  openModelBounds,
  useAnalysisStore,
  useSoundscapeStore,
  useUIStore,
} from '@/store';
import type { AnalysisConfig } from '@/types/analysis';
import type { SoundGenerationConfig } from '@/types';
import type { SourceSoundChoice } from '@/types/sceneWorkflow';
import { SIMPLE_MODE } from '@/utils/constants';
import { positionsAroundCentre } from '@/utils/positioning';

interface LoadedSource {
  name: string;
  audio: AudioUploadResult;
}

/** Name of a source: the recording's label, or the file name without its extension. */
export function sourceChoiceLabel(choice: SourceSoundChoice): string {
  return choice.kind === 'sample' ? choice.sample.label : choice.file.name.replace(/\.[^.]+$/, '');
}

async function loadSource(choice: SourceSoundChoice, context: AudioContext): Promise<LoadedSource> {
  const audio = await loadAudioFile(await sourceChoiceFile(choice), context);
  return { name: sourceChoiceLabel(choice), audio };
}

/** Decode every choice with ONE context, closed afterwards (each AudioContext holds an audio thread). */
async function loadSources(choices: SourceSoundChoice[]): Promise<LoadedSource[]> {
  const context = new AudioContext();
  try {
    return await Promise.all(choices.map((choice) => loadSource(choice, context)));
  } finally {
    void context.close();
  }
}

/**
 * New sound scene holding the chosen recordings as they are: a usage card named
 * after them and one `upload` sound card per recording, placed around the model
 * centre. The recordings then go through the uploaded-audio lane of sound
 * generation (calibration in the browser, no backend job, no orchestration), so
 * they play, save and reload like any uploaded sound.
 *
 * Every file is decoded first: one that cannot be read cancels the whole scene.
 * The cards are added as ONE undo step. Returns the new usage index, or null.
 *
 * Usage:
 * ```ts
 * const usageIndex = await createSourceScene(selected);
 * if (usageIndex !== null) openPanel(usageIndex);
 * ```
 */
export async function createSourceScene(choices: SourceSoundChoice[]): Promise<number | null> {
  if (choices.length === 0) return null;

  let sources: LoadedSource[];
  try {
    sources = await loadSources(choices);
  } catch (err) {
    notifyError(`${SIMPLE_MODE.SOURCE_SCENE_ERROR}: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }

  const bounds = useUIStore.getState().speckleBounds ?? openModelBounds();
  const positions = positionsAroundCentre(bounds, sources.length);
  const usageIndex = useAnalysisStore.getState().analysisConfigs.length;
  const firstSound = useSoundscapeStore.getState().soundConfigs.length;
  const indices = sources.map((_, i) => firstSound + i);

  beginUndoInteraction();
  try {
    const analysis = useAnalysisStore.getState();
    analysis.handleAddConfig('text');
    analysis.handleUpdateConfig(usageIndex, {
      display_name: sources.map((s) => s.name).join(SIMPLE_MODE.SOURCE_TITLE_SEPARATOR),
    } as Partial<AnalysisConfig>);

    sources.forEach(({ name, audio }, i) => {
      const sound = useSoundscapeStore.getState();
      sound.handleAddConfig('upload');
      const fields: Partial<SoundGenerationConfig> = {
        display_name: name,
        prompt: name,
        parentUsageOriginalIndex: usageIndex,
        position: positions[i],
        uploadedAudioBuffer: audio.audioBuffer,
        uploadedAudioInfo: audio.audioInfo,
        uploadedAudioUrl: audio.audioUrl,
      };
      (Object.keys(fields) as (keyof SoundGenerationConfig)[]).forEach((field) =>
        useSoundscapeStore.getState().handleUpdateConfig(indices[i], field, fields[field]),
      );
    });
  } finally {
    endUndoInteraction();
  }

  // The new scene is the one shown in the DAW / 3D scene, like a composed one.
  useUIStore.getState().setActiveSoundParentIndex(usageIndex);
  // A failed calibration is reported by the store itself.
  await useSoundscapeStore.getState().handleGenerateFiltered(indices, { skipOrchestrate: true });
  return usageIndex;
}
