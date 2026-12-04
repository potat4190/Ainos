// Global catalog admins (owner decision Q8): user ids listed in the
// ADMIN_USER_IDS environment variable, comma-separated, checked only on the
// server. There is no is_admin column. A shared demo account is never an
// admin, even if its id is listed. Every admin action is audit-logged by the
// route that performs it.
import { isDemo } from './demo.js';
import { HttpError } from './http.js';

/** The set of admin user ids (as strings) in an ADMIN_USER_IDS value; anything that isn't a positive integer is ignored. */
export function parseAdminIds(value = '') {
  return new Set(String(value).split(',').map((s) => s.trim()).filter((s) => /^[1-9]\d{0,17}$/.test(s)));
}

export function isAdmin(user, adminIds) {
  return !!user && !isDemo(user) && adminIds.has(String(user.id));
}

/** Throws 403 unless the user is a catalog admin. */
export function assertAdmin(user, adminIds) {
  if (!isAdmin(user, adminIds)) throw new HttpError(403, 'Only catalog admins can do this', 'not_admin');
}

// Admin mode: a verified admin session. Being on ADMIN_USER_IDS isn't enough
// to see or clear words awaiting permission (copyright_status
// pending_permission): the admin enters their password again
// (POST /api/admin/verify, server/account-routes.js), which marks this one
// session for an hour. Another device, a stolen cookie that outlives the hour,
// or a session from before stays out until the password is entered again.
export const ADMIN_MODE_MS = 60 * 60 * 1000;

/** When this session's admin mode ends (ms since 1970), or null when it is off. */
export function adminModeUntil(user, adminIds, now = Date.now()) {
  if (!isAdmin(user, adminIds) || !Number.isFinite(user.adminVerifiedAt)) return null;
  const until = user.adminVerifiedAt + ADMIN_MODE_MS;
  return user.adminVerifiedAt <= now && until > now ? until : null;
}

/** Whether this session is a catalog admin's, in admin mode. */
export const inAdminMode = (user, adminIds, now = Date.now()) => adminModeUntil(user, adminIds, now) !== null;

/** Throws 403 not_admin, or 403 admin_unverified for an admin outside admin mode. */
export function assertAdminMode(user, adminIds) {
  assertAdmin(user, adminIds);
  if (!inAdminMode(user, adminIds)) throw new HttpError(403, 'Enter your password again to turn on admin mode', 'admin_unverified');
}
