/** Layout of the account page (/account): nothing mounts before the account gate opens. */

import type { ReactNode } from 'react';
import { AuthGate } from '@/components/auth/AuthGate';

export default function AccountLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <AuthGate>{children}</AuthGate>;
}
