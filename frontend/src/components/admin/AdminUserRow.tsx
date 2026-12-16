'use client';

/** One account in the administrator's list: plan, block, extra generations, and its access request. */

import { useId, useRef, useState } from 'react';
import { AdminConfirm } from '@/components/admin/AdminConfirm';
import { Badge } from '@/components/ui/Badge';
import { Notice } from '@/components/ui/Notice';
import { adminApi } from '@/services/adminApi';
import type { AdminUser, AdminUserChange } from '@/types';
import { ApiError } from '@/utils/api-error';
import { ACCOUNT_PAGE, ADMIN_PAGE, FORM_FIELD_CLASS } from '@/utils/constants';

export interface AdminUserRowProps {
  user: AdminUser;
  onChanged: (user: AdminUser) => void;
}

const formatDate = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString();
};

/**
 * Usage:
 * ```tsx
 * <AdminUserRow user={user} onChanged={replace} />
 * ```
 */
export function AdminUserRow({ user, onChanged }: AdminUserRowProps) {
  const extraId = useId();
  const [extra, setExtra] = useState(String(user.extra_generations));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmBlock, setConfirmBlock] = useState(false);
  const [confirmPlan, setConfirmPlan] = useState(false);
  /** One request per row at a time, also for a second click before the row re-renders. */
  const busyRef = useRef(false);
  const toMember = user.plan !== 'member';
  const blocked = user.status === 'blocked';
  const extraValue = Number(extra);
  const extraValid = Number.isInteger(extraValue) && extraValue >= 0;

  const change = async (patch: AdminUserChange) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    try {
      onChanged(await adminApi.updateUser(user.user_id, patch));
    } catch (err) {
      setError(err instanceof ApiError && err.status !== null ? err.message : ADMIN_PAGE.CHANGE_FAILED);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  };

  return (
    <li className="site-row">
      <div className="flex flex-wrap items-center gap-2">
        <strong className="break-all">{user.email}</strong>
        {user.display_name && <span className="text-secondary-hover">{user.display_name}</span>}
        <Badge variant={user.plan === 'member' ? 'primary' : 'neutral'}>{ACCOUNT_PAGE.PLAN_NAMES[user.plan]}</Badge>
        {blocked && <Badge variant="error">{ADMIN_PAGE.USERS_BLOCKED}</Badge>}
      </div>
      <p className="m-0 text-secondary-hover">
        {ADMIN_PAGE.USED}: {user.generations_used} · {ADMIN_PAGE.PROJECTS}: {user.projects} · {formatDate(user.created_at)}
      </p>
      {user.access_request !== null && (
        <Notice type="info" message={`${ADMIN_PAGE.ACCESS_REQUEST}: ${user.access_request || '—'}`} />
      )}
      <div className="site-row__actions">
        <button
          type="button"
          className="btn-secondary site-page__button"
          disabled={busy}
          onClick={() => setConfirmPlan(true)}
        >
          {toMember ? ADMIN_PAGE.MAKE_MEMBER : ADMIN_PAGE.MAKE_FREE}
        </button>
        <button
          type="button"
          className="btn-secondary site-page__button"
          disabled={busy}
          onClick={() => (blocked ? void change({ status: 'active' }) : setConfirmBlock(true))}
        >
          {blocked ? ADMIN_PAGE.UNBLOCK : ADMIN_PAGE.BLOCK}
        </button>
        <label htmlFor={extraId} className="text-secondary-hover">
          {ADMIN_PAGE.EXTRA}
        </label>
        <input
          id={extraId}
          type="number"
          min={0}
          step={1}
          inputMode="numeric"
          className={`${FORM_FIELD_CLASS} w-20`}
          disabled={busy}
          value={extra}
          onChange={(e) => setExtra(e.target.value)}
        />
        <button
          type="button"
          className="btn-secondary site-page__button"
          disabled={busy || !extraValid || extraValue === user.extra_generations}
          onClick={() => void change({ extra_generations: extraValue })}
        >
          {ADMIN_PAGE.SAVE}
        </button>
      </div>
      {error && <Notice type="error" message={error} />}
      {confirmPlan && (
        <AdminConfirm
          title={toMember ? ADMIN_PAGE.MAKE_MEMBER : ADMIN_PAGE.MAKE_FREE}
          message={toMember ? ADMIN_PAGE.MEMBER_CONFIRM(user.email) : ADMIN_PAGE.FREE_CONFIRM(user.email)}
          confirmLabel={toMember ? ADMIN_PAGE.MAKE_MEMBER : ADMIN_PAGE.MAKE_FREE}
          onCancel={() => setConfirmPlan(false)}
          onConfirm={() => {
            setConfirmPlan(false);
            void change({ plan: toMember ? 'member' : 'free' });
          }}
        />
      )}
      {confirmBlock && (
        <AdminConfirm
          title={ADMIN_PAGE.BLOCK}
          message={ADMIN_PAGE.BLOCK_CONFIRM(user.email)}
          confirmLabel={ADMIN_PAGE.BLOCK}
          onCancel={() => setConfirmBlock(false)}
          onConfirm={() => {
            setConfirmBlock(false);
            void change({ status: 'blocked' });
          }}
        />
      )}
    </li>
  );
}
