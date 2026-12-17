/** Layout of the app (/app): nothing mounts before the account gate opens. */

import type { ReactNode } from 'react';
import { AuthGate } from '@/components/auth/AuthGate';

export default function AppLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <AuthGate>{children}</AuthGate>;
}
