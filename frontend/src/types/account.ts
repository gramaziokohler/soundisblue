/** Login and account: the backend's auth mode, the signed-in user, its plan, and the administrator's views. */

/** `cloudflare`: Cloudflare Access names the user; `clerk`: a Clerk login; `dev`: anyone, locally. */
export type AuthMode = 'cloudflare' | 'clerk' | 'dev';

/** `GET /api/public/auth-config`. */
export interface AuthConfig {
  auth_mode: AuthMode;
  clerk_publishable_key: string | null;
}

type AccountPlan = 'free' | 'member';

/** A free account's scene generations: used of limit (granted ones included), and whether one runs now. */
export interface GenerationAllowance {
  used: number;
  limit: number;
  running: boolean;
}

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
  /** Null for members, who are never counted. Absent from a backend that does not count yet. */
  generations?: GenerationAllowance | null;
  /** A free account has an open request for a full account. Absent from a backend that does not tell yet. */
  access_requested?: boolean;
  /** ISO date of the account's creation, when the backend sends it. */
  created_at?: string | null;
}

type UserStatus = 'active' | 'blocked';

/** `GET /api/admin/overview`. */
export interface AdminOverview {
  users: { total: number; free: number; member: number; blocked: number };
  today: { generations: number; sound_clips: number; speech_lines: number; signups: number };
  free_generations_per_day: number;
}

/** One account in `GET /api/admin/users`, and the answer of `PATCH /api/admin/users/{id}`. */
export interface AdminUser {
  user_id: string;
  email: string;
  display_name: string | null;
  plan: AccountPlan;
  status: string;
  extra_generations: number;
  generations_used: number;
  projects: number;
  created_at: string;
  /** The text of an open access request, or null. */
  access_request: string | null;
}

export interface AdminUsersPage {
  users: AdminUser[];
  next_cursor: string | null;
}

export interface AdminUserChange {
  plan?: AccountPlan;
  status?: UserStatus;
  extra_generations?: number;
}

export type ShareReportReason = 'illegal' | 'privacy' | 'copyright' | 'other';

/** One report of a shared project, `GET /api/admin/reports`. */
export interface AdminReport {
  id: string;
  share_id: string;
  project_name: string;
  reason: ShareReportReason;
  details: string;
  created_at: string;
  status: 'open' | 'closed';
  share_active: boolean;
}
