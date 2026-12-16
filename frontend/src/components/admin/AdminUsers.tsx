'use client';

/** The administrator's user list: search by email or name, access requests first, "Show more" by page. */

import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { AdminUserRow } from '@/components/admin/AdminUserRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { Notice } from '@/components/ui/Notice';
import { adminApi } from '@/services/adminApi';
import type { AdminUser } from '@/types';
import { ADMIN_PAGE, FORM_FIELD_CLASS } from '@/utils/constants';

/** Wait after the last key before searching. */
const SEARCH_DEBOUNCE_MS = 300;

/** Open access requests first; otherwise the server's order. */
function requestsFirst(users: readonly AdminUser[]): AdminUser[] {
  return [...users].sort((a, b) => Number(b.access_request !== null) - Number(a.access_request !== null));
}

export function AdminUsers() {
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(async (q: string, from: string | null) => {
    setLoading(true);
    setFailed(false);
    try {
      const page = await adminApi.users(q, from);
      setUsers((current) => (from ? [...current, ...page.users] : page.users));
      setCursor(page.next_cursor);
    } catch (error) {
      console.warn('[admin] users failed:', error);
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void load(query.trim(), null), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, load]);

  const sorted = useMemo(() => requestsFirst(users), [users]);
  const replace = useCallback(
    (changed: AdminUser) => setUsers((current) => current.map((u) => (u.user_id === changed.user_id ? changed : u))),
    [],
  );

  return (
    <div className="card-stack">
      <label htmlFor={searchId} className="doc-small">
        {ADMIN_PAGE.SEARCH}
      </label>
      <input
        id={searchId}
        type="search"
        className={FORM_FIELD_CLASS}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      {failed && <Notice type="error" message={ADMIN_PAGE.LOAD_FAILED} />}
      {!loading && !failed && sorted.length === 0 && <EmptyState message={ADMIN_PAGE.NO_USERS} />}
      <ul className="m-0 p-0 list-none" aria-busy={loading}>
        {sorted.map((user) => (
          <AdminUserRow key={user.user_id} user={user} onChanged={replace} />
        ))}
      </ul>
      {cursor && (
        <button
          type="button"
          className="btn-secondary site-page__button"
          disabled={loading}
          onClick={() => void load(query.trim(), cursor)}
        >
          {ADMIN_PAGE.LOAD_MORE}
        </button>
      )}
    </div>
  );
}
