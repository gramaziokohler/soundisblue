/**
 * Layout of the app (/): the route group `(app)` keeps it off every other page. Nothing mounts before the account gate
 * opens; a signed-out visitor of the fresh Home gets the app as a guest (`allowGuest`), and a project address the login.
 */

import type { ReactNode } from 'react';
import { AuthGate } from '@/components/auth/AuthGate';

export default function AppLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <AuthGate allowGuest>{children}</AuthGate>;
}
