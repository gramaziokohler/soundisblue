'use client';

/** Reports of shared projects: close one, or revoke its share link and close it (confirmed first). */

import { useCallback, useEffect, useState } from 'react';
import { AdminConfirm } from '@/components/admin/AdminConfirm';
import { Badge } from '@/components/ui/Badge';
import { EmptyState } from '@/components/ui/EmptyState';
import { Notice } from '@/components/ui/Notice';
import { adminApi } from '@/services/adminApi';
import type { AdminReport } from '@/types';
import { ADMIN_PAGE } from '@/utils/constants';

/** Open reports first, newest first within each status. */
function ordered(reports: readonly AdminReport[]): AdminReport[] {
  return [...reports].sort(
    (a, b) => Number(b.status === 'open') - Number(a.status === 'open') || b.created_at.localeCompare(a.created_at),
  );
}

export function AdminReports() {
  const [reports, setReports] = useState<AdminReport[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [revoking, setRevoking] = useState<AdminReport | null>(null);

  const load = useCallback(async () => {
    setFailed(false);
    try {
      setReports(ordered(await adminApi.reports()));
    } catch (error) {
      console.warn('[admin] reports failed:', error);
      setFailed(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const close = async (report: AdminReport, revokeShare: boolean) => {
    setBusyId(report.id);
    try {
      await adminApi.closeReport(report.id, revokeShare);
      await load();
    } catch (error) {
      console.warn('[admin] closing the report failed:', error);
      setFailed(true);
    } finally {
      setBusyId(null);
    }
  };

  if (failed && reports === null) return <Notice type="error" message={ADMIN_PAGE.LOAD_FAILED} />;
  if (reports === null) return null;
  if (reports.length === 0) return <EmptyState message={ADMIN_PAGE.NO_REPORTS} />;

  return (
    <>
      {failed && <Notice type="error" message={ADMIN_PAGE.CHANGE_FAILED} />}
      <ul className="m-0 p-0 list-none">
        {reports.map((report) => (
          <li key={report.id} className="site-row">
            <div className="flex flex-wrap items-center gap-2">
              <strong className="break-all">{report.project_name}</strong>
              <Badge variant="warning">{ADMIN_PAGE.REPORT_REASONS[report.reason]}</Badge>
              {report.status === 'closed' && <Badge variant="neutral">{ADMIN_PAGE.CLOSED}</Badge>}
              {!report.share_active && <Badge variant="neutral">{ADMIN_PAGE.LINK_REVOKED}</Badge>}
            </div>
            <p className="m-0 text-secondary-hover">
              {new Date(report.created_at).toLocaleString()} · {report.share_id}
            </p>
            {report.details && <p className="m-0 whitespace-pre-wrap">{report.details}</p>}
            {report.status === 'open' && (
              <div className="site-row__actions">
                <button
                  type="button"
                  className="btn-secondary site-page__button"
                  disabled={busyId === report.id}
                  onClick={() => void close(report, false)}
                >
                  {ADMIN_PAGE.CLOSE}
                </button>
                {report.share_active && (
                  <button
                    type="button"
                    className="btn-secondary site-page__button"
                    disabled={busyId === report.id}
                    onClick={() => setRevoking(report)}
                  >
                    {ADMIN_PAGE.REVOKE_AND_CLOSE}
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      {revoking && (
        <AdminConfirm
          title={ADMIN_PAGE.REVOKE_AND_CLOSE}
          message={ADMIN_PAGE.REVOKE_CONFIRM(revoking.project_name)}
          confirmLabel={ADMIN_PAGE.REVOKE_AND_CLOSE}
          onCancel={() => setRevoking(null)}
          onConfirm={() => {
            const report = revoking;
            setRevoking(null);
            void close(report, true);
          }}
        />
      )}
    </>
  );
}
