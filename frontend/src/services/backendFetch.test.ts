import { describe, expect, it, vi } from 'vitest';
import { backendPathOf, createBackendFetch } from '@/services/backendFetch';
import { SessionRenewal } from '@/services/sessionRenewal';
import { SHARE_VIEW } from '@/utils/constants';

const API = 'http://localhost:8000';
const PAGE = 'http://localhost:3000';

const signedOut = () => new Response(JSON.stringify({ detail: 'Sign in', code: 'signed_out' }), { status: 401 });
const ok = () => new Response('{}', { status: 200 });

/** A backendFetch whose network answers from `answers` in order, then 200. */
function setup({ answers = [] as Array<() => Response>, shareView = false, renewer = true, renewOk = true } = {}) {
  const queue = [...answers];
  const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => (queue.shift() ?? ok)());
  const renewal = new SessionRenewal();
  const renew = vi.fn(async () => {
    await Promise.resolve();
    return renewOk;
  });
  if (renewer) renewal.setRenewer(renew);
  const goToLogin = vi.fn();
  const backendFetch = createBackendFetch({
    fetchImpl,
    apiBase: API,
    pageOrigin: () => PAGE,
    isShareView: () => shareView,
    renewal,
    goToLogin,
  });
  return { backendFetch, fetchImpl, renew, goToLogin, renewal };
}

describe('backendPathOf', () => {
  it('knows our backend by its base address', () => {
    expect(backendPathOf(`${API}/api/jobs`, API, PAGE)).toBe('/api/jobs');
    expect(backendPathOf(`${API}@evil.example/api/jobs`, API, PAGE)).toBeNull();
    expect(backendPathOf('https://cdn.example/a.wav', API, PAGE)).toBeNull();
    expect(backendPathOf('/samples/a.wav', API, PAGE)).toBeNull();
    expect(backendPathOf('blob:http://localhost:3000/x', API, PAGE)).toBeNull();
    expect(backendPathOf('data:audio/wav;base64,AA', API, PAGE)).toBeNull();
  });

  it('knows backend paths on the page origin when the proxy shares it', () => {
    const page = 'https://app.example';
    expect(backendPathOf('/api/me?x=1', '', page)).toBe('/api/me?x=1');
    expect(backendPathOf('/static/sounds/a.wav', '', page)).toBe('/static/sounds/a.wav');
    expect(backendPathOf(`${page}/project-files/s/p/a.wav`, '', page)).toBe('/project-files/s/p/a.wav');
    expect(backendPathOf('/samples/a.wav', '', page)).toBeNull();
    expect(backendPathOf('//evil.example/api/me', '', page)).toBeNull();
    expect(backendPathOf('https://evil.example/api/me', '', page)).toBeNull();
  });
});

describe('backendFetch credentials', () => {
  it('sends the cookie to our backend', async () => {
    const { backendFetch, fetchImpl } = setup();
    await backendFetch(`${API}/api/jobs`);
    expect(fetchImpl.mock.calls[0][1]?.credentials).toBe('include');
  });

  it('never sends it to another host, even when asked to', async () => {
    const { backendFetch, fetchImpl } = setup();
    await backendFetch('https://cdn.example/a.wav', { credentials: 'include' });
    await backendFetch('/samples/a.wav');
    expect(fetchImpl.mock.calls.map((call) => call[1]?.credentials)).toEqual(['same-origin', 'same-origin']);
  });
});

describe('backendFetch session renewal', () => {
  it('renews once for parallel 401s and repeats each request once', async () => {
    const { backendFetch, fetchImpl, renew } = setup({ answers: [signedOut, signedOut, signedOut] });
    const responses = await Promise.all([
      backendFetch(`${API}/api/a`),
      backendFetch(`${API}/api/b`),
      backendFetch(`${API}/api/c`),
    ]);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    expect(responses.map((r) => r.status)).toEqual([200, 200, 200]);
  });

  it('repeats a request sent before a finished renewal without renewing again', async () => {
    const { backendFetch, renew, renewal } = setup({ answers: [signedOut] });
    const sent = backendFetch(`${API}/api/late`);
    await renewal.renew();
    expect((await sent).status).toBe(200);
    expect(renew).toHaveBeenCalledTimes(1);
  });

  it('does not loop when the repeated request is refused again', async () => {
    const { backendFetch, fetchImpl, renew, goToLogin } = setup({ answers: [signedOut, signedOut] });
    expect((await backendFetch(`${API}/api/a`)).status).toBe(401);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(goToLogin).not.toHaveBeenCalled();
  });

  it('goes to the login when the session cannot be renewed', async () => {
    const { backendFetch, fetchImpl, goToLogin } = setup({ answers: [signedOut], renewOk: false });
    expect((await backendFetch(`${API}/api/a`)).status).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(goToLogin).toHaveBeenCalledTimes(1);
  });

  it('renews but does not repeat a request whose body was a stream', async () => {
    const { backendFetch, fetchImpl, renew } = setup({ answers: [signedOut] });
    const body = new ReadableStream();
    expect((await backendFetch(`${API}/api/upload`, { method: 'POST', body })).status).toBe(401);
    expect(renew).toHaveBeenCalledTimes(1);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('repeats a form upload', async () => {
    const { backendFetch, fetchImpl } = setup({ answers: [signedOut] });
    const body = new FormData();
    body.append('file', new Blob(['x']));
    expect((await backendFetch(`${API}/api/upload`, { method: 'POST', body })).status).toBe(200);
    expect(fetchImpl.mock.calls[1][1]?.body).toBe(body);
  });

  it('leaves other 401s, login routes and public routes alone', async () => {
    const other = () => new Response(JSON.stringify({ detail: 'x', code: 'blocked' }), { status: 401 });
    const { backendFetch, renew } = setup({ answers: [other, signedOut, signedOut] });
    await backendFetch(`${API}/api/a`);
    await backendFetch(`${API}/api/auth/session`, { method: 'POST' });
    await backendFetch(`${API}${SHARE_VIEW.PUBLIC_API_PREFIX}/share/s1`);
    expect(renew).not.toHaveBeenCalled();
  });

  it('never renews for another host', async () => {
    const { backendFetch, renew } = setup({ answers: [signedOut] });
    expect((await backendFetch('https://cdn.example/a.wav')).status).toBe(401);
    expect(renew).not.toHaveBeenCalled();
  });

  it('does nothing outside Clerk mode', async () => {
    const { backendFetch, goToLogin } = setup({ answers: [signedOut], renewer: false });
    expect((await backendFetch(`${API}/api/a`)).status).toBe(401);
    expect(goToLogin).not.toHaveBeenCalled();
  });
});

describe('backendFetch in the share view', () => {
  it('refuses private backend routes', async () => {
    const { backendFetch, fetchImpl } = setup({ shareView: true });
    await expect(backendFetch(`${API}/api/jobs`)).rejects.toThrow(SHARE_VIEW.BLOCKED_REQUEST);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('lets public routes and other hosts through, and never renews', async () => {
    const { backendFetch, renew } = setup({ shareView: true, answers: [signedOut] });
    expect((await backendFetch(`${API}${SHARE_VIEW.PUBLIC_API_PREFIX}/share/s1/audio/a.wav`)).status).toBe(401);
    expect((await backendFetch('https://cdn.example/a.wav')).status).toBe(200);
    expect(renew).not.toHaveBeenCalled();
  });
});
