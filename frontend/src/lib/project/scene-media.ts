/**
 * Files of the scene that exist only in the browser, put into the project before the scene that refers
 * to them is saved.
 */

import { runWithoutUndo, useAnalysisStore, useSoundscapeStore } from '@/store';
import { apiService } from '@/services/api';
import type { AnalysisConfig } from '@/types/analysis';
import { ApiError } from '@/utils/api-error';
import { urlToBlob } from '@/utils/dataUrl';
import { getBlobUrlSounds } from '@/utils/soundscape-serializer';

/** Sounds this page has uploaded, as `<project id> <blob URL>`: they keep their blob URL until the next load. */
const uploadedSounds = new Map<string, string>();

interface UploadedMedia {
  /** Server file name of each sound, by event id, for the payload. */
  filenames: Record<string, string>;
  /** False when a file could not be uploaded: the scene is not fully on the server, so it must be saved again. */
  isComplete: boolean;
  /** The server's text when it refused a file (too large, or its disk is nearly full): trying again will not help. */
  refusal?: string;
}

/** HTTP statuses of a refusal another try cannot fix: 413 the file is too large, 507 the server's disk is nearly full. */
const REFUSAL_STATUSES = new Set([413, 507]);
/** `code` of the 403 when the account's space is full (backend API_ERROR_STORAGE_LIMIT). */
const STORAGE_LIMIT_CODE = 'storage_limit';

/** The server's text of a refusal that another try cannot fix. */
function refusalOf(error: unknown): string | undefined {
  if (!(error instanceof ApiError)) return undefined;
  const permanent = (error.status !== null && REFUSAL_STATUSES.has(error.status)) || error.code === STORAGE_LIMIT_CODE;
  return permanent ? error.message : undefined;
}

/**
 * `notice(projectId, skipped)` after each save: calls `show` when a save of a project skipped its media (the space is
 * full), once, until a save of it keeps them again. Autosave runs every few seconds: the notice must not.
 */
export function createMediaSkippedNotice(show: () => void): (projectId: string, skipped: boolean) => void {
  let shownFor: string | null = null;
  return (projectId, skipped) => {
    if (!skipped) {
      if (shownFor === projectId) shownFor = null;
      return;
    }
    if (shownFor === projectId) return;
    shownFor = projectId;
    show();
  };
}

/** Library and uploaded sounds. */
async function uploadBlobSounds(projectId: string): Promise<UploadedMedia> {
  let isComplete = true;
  let refusal: string | undefined;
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
        refusal ??= refusalOf(error);
        console.warn(`[scene-media] Could not upload the sound ${event.id}:`, error);
      }
    }),
  );
  return { filenames, isComplete, refusal };
}

/** Write the file name a card's file was kept under, wherever the card is by now. Not an edit of the user. */
function setOnCard(isCard: (config: AnalysisConfig) => boolean, change: Partial<AnalysisConfig>): void {
  const index = useAnalysisStore.getState().analysisConfigs.findIndex(isCard);
  if (index >= 0) runWithoutUndo(() => useAnalysisStore.getState().handleUpdateConfig(index, change));
}

/** Source recordings of the audio cards, and the reference images of the scenes; false when one failed. */
async function uploadCardFiles(projectId: string): Promise<Omit<UploadedMedia, 'filenames'>> {
  let isComplete = true;
  let refusal: string | undefined;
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
      refusal ??= refusalOf(error);
      console.warn(`[scene-media] Could not upload the file of card ${index}:`, error);
    }
  }
  return { isComplete, refusal };
}

/** Upload what the server does not have yet. */
export async function uploadSceneMedia(projectId: string): Promise<UploadedMedia> {
  const sounds = await uploadBlobSounds(projectId);
  const cards = await uploadCardFiles(projectId);
  return {
    filenames: sounds.filenames,
    isComplete: sounds.isComplete && cards.isComplete,
    refusal: sounds.refusal ?? cards.refusal,
  };
}
