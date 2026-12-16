import { describe, expect, it } from 'vitest';
import { addUsersPage, replaceUser } from '@/lib/admin/adminUsersList';
import type { AdminUser } from '@/types';

function user(id: string, request: string | null = null): AdminUser {
  return {
    user_id: id,
    email: `${id}@example.com`,
    display_name: null,
    plan: 'free',
    status: 'active',
    extra_generations: 0,
    generations_used: 0,
    projects: 0,
    created_at: '2026-12-01T00:00:00Z',
    access_request: request,
  };
}

const ids = (users: readonly AdminUser[]) => users.map((u) => u.user_id);

describe('addUsersPage', () => {
  it('puts open access requests first within the first page', () => {
    expect(ids(addUsersPage([], [user('a'), user('b', 'please'), user('c')]))).toEqual(['b', 'a', 'c']);
  });

  it('appends a further page below the rows already shown, never reordering them', () => {
    const shown = addUsersPage([], [user('a'), user('b')]);
    const next = addUsersPage(shown, [user('c'), user('d', 'please'), user('a')]);
    expect(ids(next)).toEqual(['a', 'b', 'd', 'c']);
  });
});

describe('replaceUser', () => {
  it('keeps the row where it is when its request is answered', () => {
    const shown = addUsersPage([], [user('a'), user('b', 'please'), user('c')]);
    const answered = { ...user('b'), plan: 'member' as const };
    expect(ids(replaceUser(shown, answered))).toEqual(['b', 'a', 'c']);
    expect(replaceUser(shown, answered)[0].plan).toBe('member');
  });
});
