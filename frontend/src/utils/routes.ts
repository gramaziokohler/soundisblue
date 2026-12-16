/**
 * Every page address of the site, the safe `next` target of a login, and the redirect of the old app address.
 * No `@/` imports: `next.config.ts` reads this file too.
 */

/** Query parameter that names the open project (`/app?project=<id>`). */
export const PROJECT_QUERY_PARAM = 'project';
/** Query parameter of the page a login returns to. */
export const NEXT_QUERY_PARAM = 'next';
/** What app links named before projects (`/?model_id=…`): the app says why it opened Home instead. */
export const OLD_MODEL_QUERY_PARAM = 'model_id';

export const ROUTES = {
  /** Public landing page. */
  HOME: '/',
  /** The app (Home stage, or a project with `?project=`). */
  APP: '/app',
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
  return `${ROUTES.LOGIN}?${NEXT_QUERY_PARAM}=${encodeURIComponent(safeNext(next))}`;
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

/**
 * Where a login may send the browser afterwards: a path of this site only. Anything else (`//evil`, `/\evil`,
 * `https:…`, their percent-encoded forms, a login page) gives the app.
 */
export function safeNext(value: string | null | undefined): string {
  if (!value) return ROUTES.APP;
  const decoded = decodeFully(value);
  if (decoded === null || !isPlainPath(value) || !isPlainPath(decoded)) return ROUTES.APP;
  let url: URL;
  try {
    url = new URL(value, PROBE_ORIGIN);
  } catch {
    return ROUTES.APP;
  }
  if (url.origin !== PROBE_ORIGIN || NOT_A_NEXT.includes(url.pathname)) return ROUTES.APP;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Old app links (`/?project=…`, `/?model_id=…`) open the app. Next keeps every query parameter on a redirect.
 * Shape of a `redirects()` entry of `next.config.ts`.
 */
export const LEGACY_APP_REDIRECTS = [PROJECT_QUERY_PARAM, OLD_MODEL_QUERY_PARAM].map((key) => ({
  source: ROUTES.HOME,
  has: [{ type: 'query' as const, key }],
  destination: ROUTES.APP,
  permanent: false,
}));
