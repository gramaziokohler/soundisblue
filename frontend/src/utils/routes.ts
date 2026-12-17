/**
 * Every page address of the site, the safe `next` target of a login, and the redirect of the old app address.
 * No `@/` imports: `next.config.ts` reads this file too.
 */

/** Query parameter that names the open project (`/?project=<id>`). */
export const PROJECT_QUERY_PARAM = 'project';
/** Query parameter of the page a login returns to. */
export const NEXT_QUERY_PARAM = 'next';
/** What app links named before projects (`/?model_id=…`): the app drops it and opens Home instead. */
export const OLD_MODEL_QUERY_PARAM = 'model_id';

export const ROUTES = {
  /** The app (Home stage, or a project with `?project=`): there is no landing page. */
  APP: '/',
  LOGIN: '/login',
  SIGNUP: '/signup',
  ACCOUNT: '/account',
  ADMIN: '/admin',
  DOCS: '/docs',
  TERMS: '/terms',
  PRIVACY: '/privacy',
} as const;

/** Page address of a project. */
export function projectUrl(projectId: string): string {
  return `${ROUTES.APP}?${PROJECT_QUERY_PARAM}=${encodeURIComponent(projectId)}`;
}

/** The login page, returning to `next` (a same-site path) once signed in. */
export function loginUrl(next: string): string {
  return authPageUrl(ROUTES.LOGIN, next);
}

/** The login or sign-up page, returning to `next` (passed through `safeNext`). */
export function authPageUrl(page: typeof ROUTES.LOGIN | typeof ROUTES.SIGNUP, next: string): string {
  return `${page}?${NEXT_QUERY_PARAM}=${encodeURIComponent(safeNext(next))}`;
}

/** Any origin works: only whether a path stays on it matters. */
const PROBE_ORIGIN = 'https://same-site.invalid';
/** Percent-decoding rounds before a value counts as hostile (`%252F` decodes twice). */
const MAX_DECODE_ROUNDS = 3;
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
/** Pages that would send a fresh login straight back to a login. */
const NOT_A_NEXT: readonly string[] = [ROUTES.LOGIN, ROUTES.SIGNUP];

/** Fully percent-decoded, or null when a round does not decode. */
function decodeFully(value: string): string | null {
  let current = value;
  for (let round = 0; round < MAX_DECODE_ROUNDS; round++) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return null;
    }
    if (decoded === current) return current;
    current = decoded;
  }
  return current;
}

/** A path that starts with exactly one `/`, with no backslash or control character: never another host. */
function isPlainPath(value: string): boolean {
  return value.startsWith('/') && !value.startsWith('//') && !value.includes('\\') && !CONTROL_CHARS.test(value);
}

/** The path part of an address, before its query and fragment. */
function pathPart(value: string): string {
  const end = value.search(/[?#]/);
  return end < 0 ? value : value.slice(0, end);
}

/**
 * A `.` or `..` segment, plain or encoded: the URL parser removes them, which can turn `/.//evil` into `//evil`
 * after every check. No page of the site needs one.
 */
function hasDotSegment(path: string): boolean {
  return path.split(/[/\\]/).some((segment) => segment === '.' || segment === '..');
}

/** The result resolves on the probe origin, and again once more: what a browser does with it stays here. */
function staysOnSite(path: string): boolean {
  if (!isPlainPath(path)) return false;
  try {
    return new URL(path, PROBE_ORIGIN).origin === PROBE_ORIGIN;
  } catch {
    return false;
  }
}

/**
 * Where a login may send the browser afterwards: a path of this site only. Anything else (`//evil`, `/\evil`,
 * `/.//evil`, `https:…`, their percent-encoded forms, a login page) gives the app. Every redirect target goes
 * through here (login, sign-up, the account gate, Clerk's redirect props).
 */
export function safeNext(value: string | null | undefined): string {
  if (!value) return ROUTES.APP;
  const decoded = decodeFully(value);
  if (decoded === null || !isPlainPath(value) || !isPlainPath(decoded)) return ROUTES.APP;
  if (hasDotSegment(pathPart(value)) || hasDotSegment(pathPart(decoded))) return ROUTES.APP;
  let url: URL;
  try {
    url = new URL(value, PROBE_ORIGIN);
  } catch {
    return ROUTES.APP;
  }
  if (url.origin !== PROBE_ORIGIN || NOT_A_NEXT.includes(url.pathname)) return ROUTES.APP;
  const result = `${url.pathname}${url.search}${url.hash}`;
  return staysOnSite(url.pathname) && staysOnSite(result) ? result : ROUTES.APP;
}

/**
 * Pages of a signed-in account are never kept by the browser: after a sign-out, Back must not show the previous
 * user's page from a cache. The app is the page `/` itself: its source is exact, because `/:path*` would reach the
 * share pages and the assets too. `:path*` matches the account and admin pages themselves too. Shape of a
 * `headers()` entry of `next.config.ts` (Next keeps a Cache-Control that a header rule already set).
 */
export const PRIVATE_PAGE_HEADERS = [
  ROUTES.APP,
  `${ROUTES.ACCOUNT}/:path*`,
  `${ROUTES.ADMIN}/:path*`,
].map((source) => ({
  source,
  headers: [{ key: 'Cache-Control', value: 'no-store' }],
}));

/** The app's address before it moved to `/`. */
const OLD_APP_PATH = '/app';

/**
 * Old app links (`/app`, `/app?project=…`, anything below `/app`) open the app. `:path*` matches `/app` itself too,
 * and Next keeps every query parameter on a redirect. Shape of a `redirects()` entry of `next.config.ts`.
 */
export const APP_REDIRECTS = [
  {
    source: `${OLD_APP_PATH}/:path*`,
    destination: ROUTES.APP,
    permanent: false,
  },
];
