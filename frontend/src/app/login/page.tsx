/** Sign-in page (/login): Clerk's form in Clerk mode, otherwise straight on to the app. */

import type { Metadata } from 'next';
import { AuthPage } from '@/components/auth/AuthPage';

export const metadata: Metadata = {
  title: 'Sign in | Sound is blue',
};

export default function LoginPage() {
  return <AuthPage kind="sign-in" />;
}
