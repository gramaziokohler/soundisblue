/** Administration page (/admin): figures, users and reports, for administrators only. */

import type { Metadata } from 'next';
import { AdminPage } from '@/components/admin/AdminPage';

export const metadata: Metadata = {
  title: 'Administration | Sound is blue',
  robots: { index: false, follow: false },
};

export default function AdminRoute() {
  return <AdminPage />;
}
