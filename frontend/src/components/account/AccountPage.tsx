'use client';

/**
 * The account page (/account, Clerk mode): who you are and your plan, Clerk's login details, scene generations,
 * storage and projects, and deleting the account. The other modes have no account to manage: they go to the app.
 */

import { useEffect } from 'react';
import dynamic from 'next/dynamic';
import { AccountStorage } from '@/components/account/AccountStorage';
import { DeleteAccount } from '@/components/account/DeleteAccount';
import { SitePageShell, SiteSection } from '@/components/account/SitePageShell';
import { AuthChecking } from '@/components/auth/AuthStatus';
import { GenerationCredits } from '@/components/plan/GenerationCredits';
import { RequestAccessButton } from '@/components/plan/RequestAccessButton';
import { usePlan } from '@/hooks/usePlan';
import { useAccountStore } from '@/store';
import { ACCOUNT_PAGE } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

/** Its own chunk, loaded only on this page in Clerk mode. */
const ClerkProfile = dynamic(() => import('@/components/account/ClerkProfile'), {
  ssr: false,
  loading: () => <p className="doc-small">{ACCOUNT_PAGE.PROFILE_LOADING}</p>,
});

function memberSince(createdAt: string | null | undefined): string | null {
  if (!createdAt) return null;
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? null : date.toLocaleDateString();
}

export function AccountPage() {
  const authMode = useAccountStore((s) => s.authMode);
  const me = useAccountStore((s) => s.me);
  const { isFree } = usePlan();

  useEffect(() => {
    if (authMode !== null && authMode !== 'clerk') window.location.replace(ROUTES.APP);
  }, [authMode]);

  if (authMode !== 'clerk' || !me) return <AuthChecking />;
  const since = memberSince(me.created_at);

  return (
    <SitePageShell title={ACCOUNT_PAGE.TITLE}>
      <SiteSection title={ACCOUNT_PAGE.SECTION_ACCOUNT}>
        <dl className="site-facts">
          <dt>{ACCOUNT_PAGE.EMAIL}</dt>
          <dd>{me.email}</dd>
          <dt>{ACCOUNT_PAGE.PLAN}</dt>
          <dd className="flex flex-wrap items-center gap-2">
            {ACCOUNT_PAGE.PLAN_NAMES[me.plan]}
            <RequestAccessButton className="site-page__button" />
          </dd>
          {since && (
            <>
              <dt>{ACCOUNT_PAGE.MEMBER_SINCE}</dt>
              <dd>{since}</dd>
            </>
          )}
        </dl>
      </SiteSection>

      <SiteSection title={ACCOUNT_PAGE.SECTION_GENERATIONS}>
        {isFree ? <GenerationCredits showRequest={false} /> : <p className="doc-body">{ACCOUNT_PAGE.MEMBER_GENERATIONS}</p>}
      </SiteSection>

      <AccountStorage />

      <SiteSection title={ACCOUNT_PAGE.SECTION_PROFILE}>
        <p className="doc-small">{ACCOUNT_PAGE.CLERK_DELETE_SUPERSEDED}</p>
        <div className="site-page__clerk">
          <ClerkProfile />
        </div>
      </SiteSection>

      <SiteSection title={ACCOUNT_PAGE.SECTION_DELETE}>
        <DeleteAccount email={me.email} />
      </SiteSection>
    </SitePageShell>
  );
}
