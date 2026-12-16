/**
 * Login and account calls of the backend: auth mode, the signed-in account, the exchange of a Clerk token for our
 * cookie, logout, acceptance of the terms, an access request and the deletion of the account. Separate from `api.ts`
 * so the public pages stay small.
 */

import { backendFetch } from '@/services/backendFetch';
import type { AuthConfig, Me } from '@/types';
import { ApiError } from '@/utils/api-error';
import { API_BASE_URL } from '@/utils/constants';

/** Throws an ApiError with the refusal's text and code, or with status null when no answer arrived. */
async function send(path: string, init: RequestInit | undefined, context: string): Promise<Response> {
  let response: Response;
  try {
    response = await backendFetch(`${API_BASE_URL}${path}`, init);
  } catch (error) {
    throw new ApiError(error instanceof Error ? error.message : context, null);
  }
  if (response.ok) return response;
  const body: { detail?: unknown; code?: unknown } | null = await response.json().catch(() => null);
  const detail = typeof body?.detail === 'string' ? body.detail : `${context} failed (HTTP ${response.status})`;
  throw new ApiError(detail, response.status, typeof body?.code === 'string' ? body.code : null);
}

export const authApi = {
  async getAuthConfig(): Promise<AuthConfig> {
    return (await send('/api/public/auth-config', undefined, 'Login settings')).json();
  },

  async getMe(): Promise<Me> {
    return (await send('/api/me', undefined, 'Account')).json();
  },

  /** Exchange a Clerk session token for our HttpOnly session cookie. */
  async exchangeSession(clerkToken: string): Promise<void> {
    await send('/api/auth/session', { method: 'POST', headers: { Authorization: `Bearer ${clerkToken}` } }, 'Sign in');
  },

  async logout(): Promise<void> {
    await send('/api/auth/logout', { method: 'POST' }, 'Sign out');
  },

  async acceptTerms(): Promise<void> {
    await send('/api/auth/accept-terms', { method: 'POST' }, 'Accept the terms');
  },

  /** A free account asks for a full one. One open request per user: a repeat is accepted too. */
  async requestAccess(message: string): Promise<void> {
    await send(
      '/api/access-request',
      { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ message }) },
      'Request access',
    );
  },

  /** Start deleting the account (202). Refused with code `login_not_fresh` when the login is older than 10 minutes. */
  async deleteAccount(): Promise<void> {
    await send('/api/me', { method: 'DELETE' }, 'Delete the account');
  },
};
