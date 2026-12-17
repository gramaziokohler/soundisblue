/**
 * The administrator's calls (`/api/admin/*`): figures of the day, users and their plans, reports of shared projects.
 * Every route answers 404 to anyone else, which the admin page shows as "not found". Only `app/admin` imports this.
 */

import { backendFetch } from '@/services/backendFetch';
import type { AdminOverview, AdminReport, AdminUser, AdminUserChange, AdminUsersPage } from '@/types';
import { ApiError } from '@/utils/api-error';
import { API_BASE_URL } from '@/utils/constants';

/** Throws an ApiError with the refusal's text, status and code, or with status null when no answer arrived. */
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

const json = (method: 'PATCH' | 'POST', body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
});

export const adminApi = {
  async overview(): Promise<AdminOverview> {
    return (await send('/api/admin/overview', undefined, 'Overview')).json();
  },

  /** One page of users matching `query` (email or name); `cursor` is the previous page's `next_cursor`. */
  async users(query: string, cursor: string | null): Promise<AdminUsersPage> {
    const params = new URLSearchParams({ q: query });
    if (cursor) params.set('cursor', cursor);
    return (await send(`/api/admin/users?${params.toString()}`, undefined, 'Users')).json();
  },

  async updateUser(userId: string, change: AdminUserChange): Promise<AdminUser> {
    return (await send(`/api/admin/users/${encodeURIComponent(userId)}`, json('PATCH', change), 'Change the user')).json();
  },

  async reports(): Promise<AdminReport[]> {
    const body: { reports: AdminReport[] } = await (await send('/api/admin/reports', undefined, 'Reports')).json();
    return body.reports;
  },

  async closeReport(reportId: string, revokeShare: boolean): Promise<void> {
    await send(
      `/api/admin/reports/${encodeURIComponent(reportId)}/close`,
      json('POST', { revoke_share: revokeShare }),
      'Close the report',
    );
  },
};
