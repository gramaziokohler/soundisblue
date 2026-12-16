'use client';

/** Frame of the signed-in site pages (/account, /admin): the public header with "Open the app", then a 600 px column. */

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Logo } from '@/components/ui/Logo';
import { ACCOUNT_PAGE, APP_BRAND } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

export interface SitePageShellProps {
  title: string;
  children: ReactNode;
}

/**
 * Usage:
 * ```tsx
 * <SitePageShell title="Your account">…sections…</SitePageShell>
 * ```
 */
export function SitePageShell({ title, children }: SitePageShellProps) {
  return (
    <div className="public-page">
      <header className="public-header">
        <Link href={ROUTES.HOME} className="doc-brand logo-host" aria-label={APP_BRAND}>
          <Logo size={24} />
          <span>{APP_BRAND}</span>
        </Link>
        <nav className="public-header__nav" aria-label="Main">
          <a href={ROUTES.APP}>{ACCOUNT_PAGE.OPEN_APP}</a>
        </nav>
      </header>
      <main className="doc-article site-page">
        <h1 className="doc-h1">{title}</h1>
        {children}
      </main>
    </div>
  );
}

export interface SiteSectionProps {
  title: string;
  children: ReactNode;
}

/** One titled section of a site page. */
export function SiteSection({ title, children }: SiteSectionProps) {
  const id = `section-${title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  return (
    <section className="site-section" aria-labelledby={id}>
      <h2 id={id} className="doc-h2">
        {title}
      </h2>
      {children}
    </section>
  );
}
