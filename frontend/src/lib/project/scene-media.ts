/**
 * Files of the scene that exist only in the browser, put into the project before the scene that refers
 * to them is saved.
 */

import { runWithoutUndo, useAnalysisStore, useSoundscapeStore } from '@/store';
import { apiService } from '@/services/api';
import type { AnalysisConfig } from '@/types/analysis';
import { urlToBlob } from '@/utils/dataUrl';
import { getBlobUrlSounds } from '@/utils/soundscape-serializer';

/** Sounds this page has uploaded, as `<project id> <blob URL>`: they keep their blob URL until the next load. */
const uploadedSounds = new Map<string, string>();

interface UploadedMedia {
  /** Server file name of each sound, by event id, for the payload. */
  filenames: Record<string, string>;
  /** False when a file could not be uploaded: the scene is not fully on the server, so it must be saved again. */
  isComplete: boolean;
}

/** Library and uploaded sounds. */
async function uploadBlobSounds(projectId: string): Promise<UploadedMedia> {
  let isComplete = true;
  const filenames: Record<string, string> = {};
  await Promise.all(
    getBlobUrlSounds(useSoundscapeStore.getState().soundscapeData ?? []).map(async (event) => {
      const key = `${projectId} ${event.url}`;
      try {
        const filename =
          uploadedSounds.get(key) ??
          (await apiService.uploadSceneAudio(projectId, event.id, await urlToBlob(event.url))).filename;
        uploadedSounds.set(key, filename);
        filenames[event.id] = filename;
      } catch (error) {
        isComplete = false;
        console.warn(`[scene-media] Could not upload the sound ${event.id}:`, error);
      }
    }),
  );
  return { filenames, isComplete };
}

/** Write the file name a card's file was kept under, wherever the card is by now. Not an edit of the user. */
function setOnCard(isCard: (config: AnalysisConfig) => boolean, change: Partial<AnalysisConfig>): void {
  const index = useAnalysisStore.getState().analysisConfigs.findIndex(isCard);
  if (index >= 0) runWithoutUndo(() => useAnalysisStore.getState().handleUpdateConfig(index, change));
}

/** Source recordings of the audio cards, and the reference images of the scenes; false when one failed. */
async function uploadCardFiles(projectId: string): Promise<boolean> {
  let isComplete = true;
  for (const [index, config] of useAnalysisStore.getState().analysisConfigs.entries()) {
    try {
      if (config.type === 'audio' && config.audioFile && !config.persistedAudioFilename) {
        const { audioFile } = config;
        const { filename } = await apiService.uploadSceneAudio(projectId, `ctx-audio-${index}-${Date.now()}`, audioFile);
        setOnCard((c) => c.type === 'audio' && c.audioFile === audioFile, { persistedAudioFilename: filename });
      }
      if (config.type === 'scenario' && config.referenceImages?.[0] && !config.referenceImageFilename) {
        const image = config.referenceImages[0];
        const { filename } = await apiService.uploadSceneImage(projectId, await urlToBlob(image));
        setOnCard((c) => c.type === 'scenario' && c.referenceImages?.[0] === image, { referenceImageFilename: filename });
      }
    } catch (error) {
      isComplete = false;
      console.warn(`[scene-media] Could not upload the file of card ${index}:`, error);
    }
  }
  return isComplete;
}

/** Upload what the server does not have yet. */
export async function uploadSceneMedia(projectId: string): Promise<UploadedMedia> {
  const sounds = await uploadBlobSounds(projectId);
  const cardsComplete = await uploadCardFiles(projectId);
  return { filenames: sounds.filenames, isComplete: sounds.isComplete && cardsComplete };
}
