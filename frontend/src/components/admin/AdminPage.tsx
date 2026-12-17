'use client';

/**
 * The administration page (/admin): today's figures, users and their plans, reports of shared projects. Every admin
 * route answers 404 to anyone else, so a non-administrator sees a plain "not found" and nothing of the page.
 */

import { useCallback, useEffect, useState } from 'react';
import { AdminReports } from '@/components/admin/AdminReports';
import { AdminUsers } from '@/components/admin/AdminUsers';
import { SitePageShell, SiteSection } from '@/components/account/SitePageShell';
import { AuthChecking } from '@/components/auth/AuthStatus';
import { Notice } from '@/components/ui/Notice';
import { adminApi } from '@/services/adminApi';
import type { AdminOverview } from '@/types';
import { ApiError } from '@/utils/api-error';
import { ADMIN_PAGE, AUTH } from '@/utils/constants';

const NOT_FOUND = 404;

type PageState =
  | { kind: 'loading' }
  | { kind: 'not-found' }
  | { kind: 'failed' }
  | { kind: 'ready'; overview: AdminOverview };

function Stats({ overview }: { overview: AdminOverview }) {
  const figures: [string, number][] = [
    [ADMIN_PAGE.USERS_TOTAL, overview.users.total],
    [ADMIN_PAGE.USERS_FREE, overview.users.free],
    [ADMIN_PAGE.USERS_MEMBER, overview.users.member],
    [ADMIN_PAGE.USERS_BLOCKED, overview.users.blocked],
    [ADMIN_PAGE.TODAY_GENERATIONS, overview.today.generations],
    [ADMIN_PAGE.TODAY_CLIPS, overview.today.sound_clips],
    [ADMIN_PAGE.TODAY_SPEECH, overview.today.speech_lines],
    [ADMIN_PAGE.TODAY_SIGNUPS, overview.today.signups],
    [ADMIN_PAGE.FREE_PER_DAY, overview.free_generations_per_day],
  ];
  return (
    <dl className="site-stats">
      {figures.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value.toLocaleString()}</dd>
        </div>
      ))}
    </dl>
  );
}

export function AdminPage() {
  const [state, setState] = useState<PageState>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    try {
      setState({ kind: 'ready', overview: await adminApi.overview() });
    } catch (error) {
      setState(error instanceof ApiError && error.status === NOT_FOUND ? { kind: 'not-found' } : { kind: 'failed' });
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (state.kind === 'loading') return <AuthChecking />;
  if (state.kind === 'not-found') {
    return (
      <SitePageShell title={ADMIN_PAGE.NOT_FOUND_TITLE}>
        <p className="doc-body">{ADMIN_PAGE.NOT_FOUND_TEXT}</p>
      </SitePageShell>
    );
  }
  if (state.kind === 'failed') {
    return (
      <SitePageShell title={ADMIN_PAGE.TITLE}>
        <Notice type="error" message={ADMIN_PAGE.LOAD_FAILED} />
        <button type="button" className="btn-secondary site-page__button" onClick={() => void load()}>
          {AUTH.TRY_AGAIN}
        </button>
      </SitePageShell>
    );
  }

  return (
    <SitePageShell title={ADMIN_PAGE.TITLE}>
      <SiteSection title={ADMIN_PAGE.SECTION_OVERVIEW}>
        <Stats overview={state.overview} />
      </SiteSection>
      <SiteSection title={ADMIN_PAGE.SECTION_USERS}>
        <AdminUsers />
      </SiteSection>
      <SiteSection title={ADMIN_PAGE.SECTION_REPORTS}>
        <AdminReports />
      </SiteSection>
    </SitePageShell>
  );
}
