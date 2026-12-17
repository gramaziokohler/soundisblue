/**
 * `backendFetch`: the one way to fetch from our backend. It sends the session cookie to our backend only, keeps
 * the share view on `/api/public`, and in Clerk mode renews an expired session once, then repeats the request.
 * Only a session that is gone leads to the login page; a renewal that fails for a temporary reason leaves the app
 * open (the request fails, the renewal is retried). A 403 blocked / deleting reloads once into the gate's panel.
 * Any other address (blob:, data:, the app's own files, another host) is fetched without our credentials.
 */

// Direct store import, as in services/api.ts: the barrel imports every store, which import this file.
import { isShareViewActive } from '@/store/shareViewStore';
import { claimReload } from '@/lib/auth/reloadOnce';
import { sessionRenewal, type SessionRenewal } from '@/services/sessionRenewal';
import { API_BASE_URL, AUTH, SHARE_VIEW } from '@/utils/constants';
import { loginUrl } from '@/utils/routes';

/** Paths the reverse proxy sends to the backend when it shares the page's origin. */
const BACKEND_PATH_PREFIXES: readonly string[] = ['/api/', '/static/', '/project-files/'];
/** Login routes answer for themselves: a refusal there never starts a renewal. */
const AUTH_PATH_PREFIX = '/api/auth/';
const UNAUTHORIZED = 401;
const FORBIDDEN = 403;
const SIGNED_OUT_CODE = 'signed_out';
/** Refusals of the account itself: the gate explains them, the app cannot go on. */
const ACCOUNT_REFUSED_CODES: ReadonlySet<string> = new Set(['blocked', 'deleting']);
/** Only to resolve relative addresses outside a browser. */
const FALLBACK_ORIGIN = 'http://localhost';

interface BackendFetchDeps {
  fetchImpl: typeof fetch;
  /** `API_BASE_URL`: our backend's origin, or '' when it shares the page's origin. */
  apiBase: string;
  pageOrigin: () => string;
  isShareView: () => boolean;
  renewal: SessionRenewal;
  /** `signed-out`: sign in again, back to this page; `refused`: reload into the gate's explanation. */
  leave: (reason: 'signed-out' | 'refused') => void;
}

/** Path (with query) of a backend address, or null when it is not our backend. */
export function backendPathOf(url: string, apiBase: string, pageOrigin: string): string | null {
  if (/^(blob|data):/i.test(url)) return null;
  if (apiBase) {
    if (!url.startsWith(apiBase)) return null;
    const rest = url.slice(apiBase.length);
    // `http://localhost:8000@evil.example` starts with the base too.
    return rest.startsWith('/') && !rest.startsWith('//') ? rest : null;
  }
  let parsed: URL;
  try {
    parsed = new URL(url, pageOrigin);
  } catch {
    return null;
  }
  if (parsed.origin !== pageOrigin) return null;
  return BACKEND_PATH_PREFIXES.some((prefix) => parsed.pathname.startsWith(prefix))
    ? `${parsed.pathname}${parsed.search}`
    : null;
}

/** A body that can be sent again; a stream is read by the first attempt. */
function isRepeatable(body: RequestInit['body']): boolean {
  return !(typeof ReadableStream !== 'undefined' && body instanceof ReadableStream);
}

/** The refusal code of a 401 or 403, or null. */
async function refusalCode(response: Response): Promise<string | null> {
  if (response.status !== UNAUTHORIZED && response.status !== FORBIDDEN) return null;
  try {
    const body: unknown = await response.clone().json();
    return typeof body === 'object' && body !== null && 'code' in body && typeof body.code === 'string'
      ? body.code
      : null;
  } catch {
    return null;
  }
}

/** A `backendFetch` over the given dependencies. Exported for its test. */
export function createBackendFetch(deps: BackendFetchDeps): (url: string, init?: RequestInit) => Promise<Response> {
  return async (url, init) => {
    const path = backendPathOf(url, deps.apiBase, deps.pageOrigin());
    if (path === null) {
      // Never our cookie to another host; a caller's explicit `omit` stays.
      return deps.fetchImpl(url, { ...init, credentials: init?.credentials === 'omit' ? 'omit' : 'same-origin' });
    }
    const isPublic = path.startsWith(SHARE_VIEW.PUBLIC_API_PREFIX);
    // The share view has no identity and Cloudflare Access only lets the public prefix through.
    if (deps.isShareView() && !isPublic) {
      console.warn('[share] blocked non-public request in share view:', url);
      throw new Error(SHARE_VIEW.BLOCKED_REQUEST);
    }
    const options: RequestInit = { ...init, credentials: 'include' };
    const sentAfter = deps.renewal.generation;
    const response = await deps.fetchImpl(url, options);

    const mayRenew = deps.renewal.enabled && !isPublic && !path.startsWith(AUTH_PATH_PREFIX) && !deps.isShareView();
    if (!mayRenew) return response;
    const code = await refusalCode(response);
    if (response.status === FORBIDDEN && code !== null && ACCOUNT_REFUSED_CODES.has(code)) {
      deps.leave('refused');
      return response;
    }
    if (response.status !== UNAUTHORIZED || code !== SIGNED_OUT_CODE) return response;
    // Renewed by another request (or tab) since this one left: repeat it without renewing again. Any other outcome
    // is the renewal's to handle (login, gate, or a retry while the app stays open): this request fails as it is.
    const renewed = deps.renewal.generation !== sentAfter || (await deps.renewal.renew()) === 'renewed';
    if (!renewed) return response;
    return isRepeatable(init?.body) ? deps.fetchImpl(url, options) : response;
  };
}

let leavingForLogin = false;

/** Go to the login (`signed-out`) or reload into the gate (`refused`, once: never a loop). */
function leavePage(reason: 'signed-out' | 'refused'): void {
  if (leavingForLogin || typeof window === 'undefined') return;
  if (reason === 'refused' && !claimReload(window.sessionStorage, AUTH.GATE_RELOAD_STORAGE_KEY, Date.now(), AUTH.RELOAD_GUARD_MS)) {
    return;
  }
  leavingForLogin = true;
  if (reason === 'refused') {
    window.location.reload();
  } else {
    const { pathname, search, hash } = window.location;
    window.location.assign(loginUrl(`${pathname}${search}${hash}`));
  }
  // The user may cancel leaving ("Leave site?"): no event says so, but a page still here after a while stayed.
  window.setTimeout(() => {
    leavingForLogin = false;
  }, AUTH.LEAVE_CANCEL_RESET_MS);
}

if (typeof window !== 'undefined') {
  // A page restored from the back/forward cache left once already: it may leave again.
  window.addEventListener('pageshow', () => {
    leavingForLogin = false;
  });
  sessionRenewal.setExit(leavePage);
}

export const backendFetch = createBackendFetch({
  fetchImpl: (input, init) => fetch(input, init),
  apiBase: API_BASE_URL,
  pageOrigin: () => (typeof window === 'undefined' ? FALLBACK_ORIGIN : window.location.origin),
  isShareView: isShareViewActive,
  renewal: sessionRenewal,
  leave: leavePage,
});

/**
 * Ask the backend whether the session still holds, renewing it when it expired. The event stream calls it before
 * reconnecting: an `EventSource` error does not say whether the login ran out. Nothing to do outside Clerk mode.
 */
export async function checkSession(): Promise<void> {
  if (!sessionRenewal.enabled) return;
  await backendFetch(`${API_BASE_URL}/api/me`).catch(() => undefined);
}
