'use client';

/**
 * The landing page's main action. It opens the app for a signed-in visitor and in the modes without a Clerk
 * login, and the sign-up page otherwise. Never loads Clerk: it only asks our backend.
 *
 * Usage:
 * ```tsx
 * <StartLink className="landing__cta" />
 * ```
 */

import { useEffect, useState } from 'react';
import { authApi } from '@/services/authApi';
import { ROUTES } from '@/utils/routes';

interface StartLinkProps {
  className: string;
}

export function StartLink({ className }: StartLinkProps) {
  // The app until known: a visitor who clicks early meets the app's own login check.
  const [href, setHref] = useState<string>(ROUTES.APP);

  useEffect(() => {
    let cancelled = false;
    const target = async (): Promise<string> => {
      const { auth_mode } = await authApi.getAuthConfig();
      if (auth_mode !== 'clerk') return ROUTES.APP;
      return authApi.getMe().then(() => ROUTES.APP, () => ROUTES.SIGNUP);
    };
    target()
      .then((next) => {
        if (!cancelled) setHref(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <a className={className} href={href}>
      Start
    </a>
  );
}
