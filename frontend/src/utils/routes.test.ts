import { describe, expect, it } from 'vitest';
import { LEGACY_APP_REDIRECTS, loginUrl, projectUrl, ROUTES, safeNext } from '@/utils/routes';

describe('safeNext', () => {
  it.each([
    ['/app', '/app'],
    ['/app?project=abc', '/app?project=abc'],
    ['/app?project=abc#x', '/app?project=abc#x'],
    ['/account', '/account'],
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
    'https://evil.example/app',
    'javascript:alert(1)',
    ' /app',
    '/\t/evil.example',
    '%2F%2Fevil.example',
    '/%2F%2Fevil.example',
    '/%5Cevil.example',
    '/%252F%252Fevil.example',
    '/%E0%A4%A',
    '/login',
    '/signup?next=/app',
  ])('falls back to the app for %s', (value) => {
    expect(safeNext(value)).toBe(ROUTES.APP);
  });
});

describe('page addresses', () => {
  it('opens a project inside the app', () => {
    expect(projectUrl('a b')).toBe('/app?project=a%20b');
  });

  it('carries a safe next through the login page', () => {
    expect(loginUrl('/app?project=p1')).toBe('/login?next=%2Fapp%3Fproject%3Dp1');
    expect(loginUrl('//evil.example')).toBe('/login?next=%2Fapp');
  });
});

describe('old project links', () => {
  it('send / with a project or an old model id to the app, keeping the query', () => {
    expect(LEGACY_APP_REDIRECTS).toEqual([
      { source: '/', has: [{ type: 'query', key: 'project' }], destination: '/app', permanent: false },
      { source: '/', has: [{ type: 'query', key: 'model_id' }], destination: '/app', permanent: false },
    ]);
    // Next passes the query through unless the destination sets its own.
    for (const rule of LEGACY_APP_REDIRECTS) expect(rule.destination).not.toContain('?');
  });
});
