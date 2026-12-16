/** Login and account: the backend's auth mode, the signed-in user, and the codes of its refusals. */

/** `cloudflare`: Cloudflare Access names the user; `clerk`: a Clerk login; `dev`: anyone, locally. */
export type AuthMode = 'cloudflare' | 'clerk' | 'dev';

/** `GET /api/public/auth-config`. */
export interface AuthConfig {
  auth_mode: AuthMode;
  clerk_publishable_key: string | null;
}

type AccountPlan = 'free' | 'member';

/** `GET /api/me`. */
export interface Me {
  email: string;
  user_id: string;
  display_name: string | null;
  plan: AccountPlan;
  status: string;
  is_admin: boolean;
  auth_mode: AuthMode;
  terms_accepted: boolean;
}
