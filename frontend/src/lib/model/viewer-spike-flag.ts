/** Dev-only switch of the local-models viewer spike (`?spike=1`, plan step S0.2). */

import { useSyncExternalStore } from 'react';
import { VIEWER_SPIKE } from '@/utils/constants';

/** Always false in a production build. Browser only: false during server rendering. */
export function isViewerSpikeActive(): boolean {
  if (process.env.NODE_ENV === 'production' || typeof window === 'undefined') return false;
  return new URLSearchParams(window.location.search).get(VIEWER_SPIKE.QUERY_PARAM) === '1';
}

const subscribe = () => () => {};
const readUrl = () => (isViewerSpikeActive() ? VIEWER_SPIKE.MODEL_URL : undefined);

/** Stand-in model URL that switches the scene to its model layout; undefined without `?spike=1`. */
export function useViewerSpikeModelUrl(): string | undefined {
  return useSyncExternalStore(subscribe, readUrl, () => undefined);
}
