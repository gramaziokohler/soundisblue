/** Frame of every doc page: a small header with the logo linking back to the app, then the 600 px article. */

import type { ReactNode } from 'react';
import Link from 'next/link';
import { Logo } from '@/components/ui/Logo';
import { ROUTES } from '@/utils/routes';

interface DocShellProps {
  children: ReactNode;
}

export function DocShell({ children }: DocShellProps) {
  return (
    <div className="doc-page">
      <header className="doc-header">
        <Link href={ROUTES.APP} className="doc-brand logo-host" aria-label="Sound is blue, back to the app">
          <Logo size={24} />
          <span>Sound is blue</span>
        </Link>
      </header>
      <article className="doc-article">{children}</article>
    </div>
  );
}
