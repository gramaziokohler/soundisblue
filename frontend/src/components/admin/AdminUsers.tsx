'use client';

/**
 * The administrator's user list: search by email or name, access requests first, "Show more" by page. Only the
 * answer of the latest request counts, and rows already shown keep their place.
 */

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { AdminUserRow } from '@/components/admin/AdminUserRow';
import { EmptyState } from '@/components/ui/EmptyState';
import { Notice } from '@/components/ui/Notice';
import { addUsersPage, replaceUser } from '@/lib/admin/adminUsersList';
import { adminApi } from '@/services/adminApi';
import type { AdminUser } from '@/types';
import { ADMIN_PAGE, FORM_FIELD_CLASS } from '@/utils/constants';

/** Wait after the last key before searching. */
const SEARCH_DEBOUNCE_MS = 300;

export function AdminUsers() {
  const searchId = useId();
  const [query, setQuery] = useState('');
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  /** Numbers the requests: an older one that answers late is ignored. */
  const requestRef = useRef(0);

  const load = useCallback(async (q: string, from: string | null) => {
    const request = ++requestRef.current;
    setLoading(true);
    setFailed(false);
    try {
      const page = await adminApi.users(q, from);
      if (request !== requestRef.current) return;
      setUsers((current) => addUsersPage(from ? current : [], page.users));
      setCursor(page.next_cursor);
    } catch (error) {
      if (request !== requestRef.current) return;
      console.warn('[admin] users failed:', error);
      setFailed(true);
    } finally {
      if (request === requestRef.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Another search: the rows and the next page of the previous one no longer apply.
    requestRef.current += 1;
    setUsers([]);
    setCursor(null);
    setLoading(true);
    const timer = window.setTimeout(() => void load(query.trim(), null), SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [query, load]);

  const replace = useCallback((changed: AdminUser) => setUsers((current) => replaceUser(current, changed)), []);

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
      {!loading && !failed && users.length === 0 && <EmptyState message={ADMIN_PAGE.NO_USERS} />}
      <ul className="m-0 p-0 list-none" aria-busy={loading}>
        {users.map((user) => (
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
