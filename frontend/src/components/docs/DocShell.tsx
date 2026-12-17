/** Frame of every doc page: a small header with the logo and "Open the app" (both lead to the app), then the 600 px article. */

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Logo } from '@/components/ui/Logo';
import { ACCOUNT_PAGE, APP_BRAND } from '@/utils/constants';
import { ROUTES } from '@/utils/routes';

interface DocShellProps {
  children: ReactNode;
}

export function DocShell({ children }: DocShellProps) {
  return (
    <div className="doc-page">
      <header className="doc-header">
        <Link href={ROUTES.APP} className="doc-brand logo-host" aria-label={APP_BRAND}>
          <Logo size={24} />
          <span>{APP_BRAND}</span>
        </Link>
        <nav className="public-header__nav" aria-label="Main">
          <a href={ROUTES.APP}>{ACCOUNT_PAGE.OPEN_APP}</a>
        </nav>
      </header>
      <article className="doc-article">{children}</article>
    </div>
  );
}
