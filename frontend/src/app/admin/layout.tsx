/** Layout of the administration page (/admin): nothing mounts before the account gate opens (any auth mode). */

import type { ReactNode } from 'react';
import { AuthGate } from '@/components/auth/AuthGate';

export default function AdminLayout({ children }: Readonly<{ children: ReactNode }>) {
  return <AuthGate>{children}</AuthGate>;
}
