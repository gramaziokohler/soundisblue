import { describe, expect, it } from 'vitest';
import { APP_REDIRECTS, loginUrl, PRIVATE_PAGE_HEADERS, projectUrl, ROUTES, safeNext } from '@/utils/routes';

describe('safeNext', () => {
  it.each([
    ['/', '/'],
    ['/?project=abc', '/?project=abc'],
    ['/?project=abc#x', '/?project=abc#x'],
    ['/account', '/account'],
    ['/?project=a&x=//y#z', '/?project=a&x=//y#z'],
    ['/docs/x', '/docs/x'],
  ])('keeps the same-site path %s', (value, expected) => {
    expect(safeNext(value)).toBe(expected);
  });

  it.each([
    null,
    undefined,
    '',
    'app',
    '//evil.example',
    '///evil.example',
    '/\\evil.example',
    '\\\\evil.example',
    'https://evil.example/',
    'javascript:alert(1)',
    ' /',
    '/\t/evil.example',
    '%2F%2Fevil.example',
    '/%2F%2Fevil.example',
    '/%5Cevil.example',
    '/%252F%252Fevil.example',
    '/%E0%A4%A',
    '/login',
    '/signup?next=/',
    '/.//evil.example',
    '/..//evil.example',
    '/a/..//evil.example',
    '/%2e//evil.example',
    '/%2E//evil.example',
    '/%2e%2e//evil.example',
    '/.%2e//evil.example',
    '/%252e//evil.example',
    '/./\\evil.example',
    '/docs/./x',
    '/docs/../account',
    '/\t/evil.example',
    '/\n/evil.example',
    '/\r\n',
  ])('falls back to the app (/) for %j', (value) => {
    expect(safeNext(value)).toBe(ROUTES.APP);
  });
});

/** Deterministic pseudo-random numbers (mulberry32), so a failure can be replayed. */
function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Pieces an attacker would combine: slashes, dots, encodings, schemes, whitespace. */
const PIECES = [
  '/', '//', '\\', '.', '..', '%2e', '%2E', '%2f', '%2F', '%5c', '%25', '%252f', '?', '#', '@', ':',
  'evil.example', 'app', 'https:', 'javascript:', '\t', '\n', '\r', ' ', '%09', '%0a', '%00', 'x', '&', '=',
];

describe('safeNext over generated values', () => {
  const SITE = 'https://soundisblue.com';
  const random = seededRandom(20261216);
  const values = Array.from({ length: 20000 }, () => {
    const length = 1 + Math.floor(random() * 8);
    const start = random() < 0.8 ? '/' : '';
    return start + Array.from({ length }, () => PIECES[Math.floor(random() * PIECES.length)]).join('');
  });

  it('always keeps the result on the site', () => {
    const escaped = values.filter((value) => {
      const result = safeNext(value);
      return new URL(result, SITE).origin !== SITE || !result.startsWith('/') || result.startsWith('//') || result.includes('\\');
    });
    expect(escaped).toEqual([]);
  });
});

describe('page addresses', () => {
  it('opens a project inside the app', () => {
    expect(projectUrl('a b')).toBe('/?project=a%20b');
  });

  it('carries a safe next through the login page', () => {
    expect(loginUrl('/?project=p1')).toBe('/login?next=%2F%3Fproject%3Dp1');
    expect(loginUrl('//evil.example')).toBe('/login?next=%2F');
  });
});

describe('private pages', () => {
  it('are never stored by the browser (Back after a sign-out)', () => {
    expect(PRIVATE_PAGE_HEADERS).toEqual(
      ['/', '/account/:path*', '/admin/:path*'].map((source) => ({
        source,
        headers: [{ key: 'Cache-Control', value: 'no-store' }],
      })),
    );
  });

  it('name the app page exactly: a catch-all would reach the share pages and the assets', () => {
    expect(PRIVATE_PAGE_HEADERS[0].source).toBe('/');
    for (const rule of PRIVATE_PAGE_HEADERS) expect(rule.source).not.toBe('/:path*');
  });
});

describe('old app address', () => {
  it('sends /app and everything below it to the app, keeping the query', () => {
    expect(APP_REDIRECTS).toEqual([{ source: '/app/:path*', destination: '/', permanent: false }]);
    // Next passes the query through unless the destination sets its own.
    for (const rule of APP_REDIRECTS) expect(rule.destination).not.toContain('?');
  });
});
