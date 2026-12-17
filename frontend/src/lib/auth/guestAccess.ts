/** Where the account gate shows the app to a visitor without an account. */

import { LOCAL_PROJECT } from '@/utils/constants';

/**
 * A page that allows guests (the app) shows them its fresh Home stage only: an address with `?project=` names somebody's
 * project, which needs its owner, so a visitor to it goes to the login as before.
 */
export function guestMayOpen(pageAllowsGuests: boolean, search: string): boolean {
  return pageAllowsGuests && !new URLSearchParams(search).get(LOCAL_PROJECT.QUERY_PARAM);
}
