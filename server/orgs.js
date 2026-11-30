// Churches (orgs): roles and the one access helper every org-scoped route uses
// (spec 5.1-5.2). memberOrgIds is also used by the listener routes (lyrics
// visibility), so keep its signature.
import { HttpError } from './http.js';
import { isDemo, isChurchDemo, DEMO_ORG_ID } from './demo.js';

export const ROLES = ['admin', 'leader', 'operator', 'member'];

/** Who may do what: the roles table of spec 5.1, in one place. */
export const ROLE_CAN = Object.freeze({
  'org.view': ['admin', 'leader', 'operator', 'member'],
  'setlist.edit': ['admin', 'leader'],
  'song.edit': ['admin', 'leader'],
  'projection.run': ['admin', 'leader', 'operator'],
  'members.manage': ['admin'],
  'org.edit': ['admin'],
  'org.delete': ['admin'],
  'org.audit': ['admin'],
});

// What the shared church demo may never do, even as the demo church's admin (spec 5.7).
const CHURCH_DEMO_FORBIDDEN = new Set(['members.manage', 'org.edit', 'org.delete']);

/**
 * The role the church demo is "Viewing as" (spec 5.7 role preview): the
 * session's choice, but only for the church demo account in the demo church.
 * For every other user and org the stored role is the only one that counts.
 */
export function effectiveRole(user, orgId, role) {
  if (isChurchDemo(user) && orgId === DEMO_ORG_ID && ROLES.includes(user.demoRole)) return user.demoRole;
  return role;
}

/** The ids of the orgs a user belongs to (for "global + my orgs" visibility). */
export async function memberOrgIds(store, user) {
  if (!user) return [];
  return (await store.all('SELECT org_id FROM org_members WHERE user_id = ?', [user.id])).map((r) => r.org_id);
}

const notFound = () => new HttpError(404, 'Church not found', 'not_found');

/**
 * The user's membership of orgId if their role allows `permission`.
 * Non-members get 404 (so they can't learn the org exists); members whose
 * role lacks the permission get 403 (so the UI can say why). The org id from
 * the client is only ever an input here: the membership comes from the
 * database. Returns { org_id, role, org: { id, name, default_language } }.
 */
export async function requireRole(store, user, orgId, permission) {
  const allowed = ROLE_CAN[permission];
  if (!allowed) throw new Error(`requireRole: unknown permission ${permission}`);
  if (!user?.id || typeof orgId !== 'string' || !orgId || orgId.length > 64) throw notFound();
  // The shared demo accounts: the listener demo has no church; the church demo only the demo church.
  if (isDemo(user) && !(isChurchDemo(user) && orgId === DEMO_ORG_ID)) throw notFound();
  const row = await store.get(`SELECT m.role, o.id, o.name, o.default_language, o.hymnal_id FROM org_members m JOIN orgs o ON o.id = m.org_id
    WHERE m.org_id = ? AND m.user_id = ?`, [orgId, user.id]);
  if (!row) throw notFound();
  if (isChurchDemo(user) && CHURCH_DEMO_FORBIDDEN.has(permission)) {
    throw new HttpError(403, 'The shared demo can’t do this. Sign up to use it.', 'demo_not_allowed');
  }
  const role = effectiveRole(user, row.id, row.role);
  if (!allowed.includes(role)) throw new HttpError(403, 'Your role in this church can’t do this', 'forbidden_role');
  return { org_id: row.id, role, org: { id: row.id, name: row.name, default_language: row.default_language, hymnal_id: row.hymnal_id ?? null } };
}

/**
 * Touch the org row first: on Postgres this locks it, so two admins demoting
 * each other at once run one after the other and the last-admin check holds.
 * → whether the church (still) exists
 */
export const lockOrg = async (t, orgId) => (await t.run('UPDATE orgs SET created_at = created_at WHERE id = ?', [orgId])).changes > 0;

/** The same for an account: 401 when it has just been deleted. Lock the user before any church. */
export async function lockUser(t, userId) {
  if (!(await t.run('UPDATE users SET created_at = created_at WHERE id = ?', [userId])).changes) throw new HttpError(401, 'Not logged in', 'unauthorized');
}

/**
 * Write to a church: fn(t, membership) in a transaction that holds the church's
 * row and reads the user's role again, so a person removed (or a church
 * deleted) after the route's first check writes nothing.
 */
export const orgTx = (store, user, orgId, permission, fn) => store.tx(async (t) => {
  await lockOrg(t, orgId);
  return fn(t, await requireRole(t, user, orgId, permission));
});

/** 409 when taking `member` ({ role }) out of the admin role would leave the church without one. */
export async function keepAnAdmin(t, orgId, member, message = 'A church needs at least one admin: make someone else an admin first') {
  if (member.role !== 'admin') return;
  const { n } = await t.get("SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND role = 'admin'", [orgId]);
  if (Number(n) <= 1) throw new HttpError(409, message, 'last_admin');
}

/** What a role may do, for the UI (the server checks again on every request). */
export const permissionsOf = (role, user) => Object.keys(ROLE_CAN)
  .filter((p) => ROLE_CAN[p].includes(role) && !(isChurchDemo(user) && CHURCH_DEMO_FORBIDDEN.has(p)));
