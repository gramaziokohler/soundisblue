/** Account page (/account): profile, generations, storage, projects and deletion (Clerk mode). */

import type { Metadata } from 'next';
import { AccountPage } from '@/components/account/AccountPage';

export const metadata: Metadata = {
  title: 'Your account | Sound is blue',
};

export default function AccountRoute() {
  return <AccountPage />;
}
