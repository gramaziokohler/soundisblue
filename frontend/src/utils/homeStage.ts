import { LOCAL_PROJECT } from '@/utils/constants';

/**
 * True when the current URL is the fresh Home stage: no `?project=`. That stage starts empty on every load and never autosaves.
 * Always false during SSR.
 */
export function isFreshHomeUrl(): boolean {
  if (typeof window === 'undefined') return false;
  return !new URLSearchParams(window.location.search).get(LOCAL_PROJECT.QUERY_PARAM);
}
