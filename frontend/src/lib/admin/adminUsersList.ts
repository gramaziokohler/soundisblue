/**
 * The rows of the administrator's user list: open access requests first within each page as it arrives, and rows
 * already shown never move (an answered request, "Show more"). Pure, so it is tested.
 */

import type { AdminUser } from '@/types';

/** Open access requests first; otherwise the server's order. */
function requestsFirst(users: readonly AdminUser[]): AdminUser[] {
  return [...users].sort((a, b) => Number(b.access_request !== null) - Number(a.access_request !== null));
}

/** `shown` followed by the new page's users that are not shown yet. */
export function addUsersPage(shown: readonly AdminUser[], page: readonly AdminUser[]): AdminUser[] {
  const known = new Set(shown.map((u) => u.user_id));
  return [...shown, ...requestsFirst(page.filter((u) => !known.has(u.user_id)))];
}

/** The changed account in its row's place. */
export function replaceUser(shown: readonly AdminUser[], changed: AdminUser): AdminUser[] {
  return shown.map((u) => (u.user_id === changed.user_id ? changed : u));
}
