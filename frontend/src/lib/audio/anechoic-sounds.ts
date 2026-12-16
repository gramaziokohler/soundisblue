/** Cached access to the anechoic recordings the backend serves (their list and audio files) and to source-choice files. */

import { apiService } from '@/services/api';
import type { AnechoicSound, SourceSoundChoice } from '@/types/sceneWorkflow';

let listRequest: Promise<AnechoicSound[]> | null = null;
const fileRequests = new Map<string, Promise<File>>();

/** Cache a request; a failed one is forgotten so the next call retries. */
function remember<T>(request: Promise<T>, forget: () => void): Promise<T> {
  return request.catch((err: unknown) => {
    forget();
    throw err;
  });
}

/** The recordings offered in the composer's single source mode, fetched once per page. */
export function listAnechoicSounds(): Promise<AnechoicSound[]> {
  if (!listRequest) {
    listRequest = remember(apiService.listAnechoicSounds(), () => {
      listRequest = null;
    });
  }
  return listRequest;
}

/** The audio file behind a source choice: a recording is downloaded once and shared by preview and placement. */
export function sourceChoiceFile(choice: SourceSoundChoice): Promise<File> {
  if (choice.kind === 'file') return Promise.resolve(choice.file);
  let request = fileRequests.get(choice.id);
  if (!request) {
    request = remember(apiService.fetchAnechoicSound(choice.sample), () => fileRequests.delete(choice.id));
    fileRequests.set(choice.id, request);
  }
  return request;
}
