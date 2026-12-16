/** Sign-up page (/signup): Clerk's form in Clerk mode, otherwise straight on to the app. */

import type { Metadata } from 'next';
import { AuthPage } from '@/components/auth/AuthPage';

export const metadata: Metadata = {
  title: 'Create an account | Sound is blue',
};

export default function SignupPage() {
  return <AuthPage kind="sign-up" />;
}
