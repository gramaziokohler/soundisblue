'use client';

/**
 * Clerk's profile (email addresses, sign-in methods, devices), loaded lazily by `AccountPage` in Clerk mode only. It
 * renders inside the account gate's ClerkProvider. Clerk's own "Delete account" is hidden: it would remove the login
 * and leave the projects, so the page's own deletion replaces it.
 */

import { UserProfile } from '@clerk/react';

const APPEARANCE = {
  elements: {
    profileSection__danger: { display: 'none' },
  },
};

export default function ClerkProfile() {
  return <UserProfile routing="hash" appearance={APPEARANCE} />;
}
