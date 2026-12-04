// Account routes (spec 5.5, S20): display name, password, log out everywhere,
// delete the account, and a catalog admin's admin mode. None of them for the
// shared demo accounts. Registered by createApp (server/app.js) with the
// shared context.
import { HttpError, sendJson, readJson } from './http.js';
import { hashPassword, verifyPassword, validateCredentials, createSession, sessionCookie, clearCookie, rateLimit, setSessionAdminVerified } from './auth.js';
import { noDemo } from './demo.js';
import { isAdmin, assertAdmin, adminModeUntil } from './admin.js';
import { assertGoodPassword, passwordProblem } from './password-policy.js';
import { audit } from './audit.js';
import { str } from './validate.js';
import { inList } from './store.js';
import { lockOrg, lockUser, keepAnAdmin } from './orgs.js';

export function register(ctx) {
  const { r, store, auth, adminIds, isSecure, trustProxy, hub } = ctx;
  const secureOf = (req) => ({ secure: isSecure(req, { trustProxy }) });

  const wrongPassword = () => new HttpError(403, 'That isn’t your password', 'wrong_password');

  /**
   * 403 unless `password` is the user's own. A stolen session can't be used to
   * guess it: 5 tries a minute and 30 a day per account, shared by every route
   * that asks. 403, not 401: the session is fine, and a 401 signs the app out.
   * → the password's hash, to check under a lock that it hasn't changed since
   */
  async function confirmPassword(user, password) {
    await rateLimit(store, `user:${user.id}:password`, { limit: 5, windowSec: 60, message: 'Too many password tries, wait a minute' });
    await rateLimit(store, `user:${user.id}:password`, { limit: 30, windowSec: 86_400, message: 'Too many password tries today, try again tomorrow' });
    const row = await store.get('SELECT password_hash FROM users WHERE id = ?', [user.id]);
    if (typeof password !== 'string' || password.length > 200 || !row || !(await verifyPassword(password, row.password_hash))) {
      throw wrongPassword();
    }
    return row.password_hash;
  }

  r.patch('/api/me', auth(noDemo(async ({ req, res, user }) => {
    const name = str((await readJson(req)).display_name, { name: 'display_name', min: 1, max: 40 });
    await rateLimit(store, `user:${user.id}:profile`, { limit: 60, windowSec: 3600, message: 'Too many changes, try again later' });
    await store.run('UPDATE users SET display_name = ? WHERE id = ?', [name, user.id]);
    sendJson(res, 200, { ok: true, display_name: name });
  })));

  // A new password signs every other device out and gives this one a new session.
  r.post('/api/me/password', auth(noDemo(async ({ req, res, user }) => {
    const body = await readJson(req);
    validateCredentials(user.username, body.new_password);
    assertGoodPassword(body.new_password, { username: user.username, admin: isAdmin(user, adminIds) });
    const old = await confirmPassword(user, body.password);
    const hash = await hashPassword(body.new_password);
    // All or nothing, and only over the password that was confirmed: of two changes at once, one wins.
    const token = await store.tx(async (t) => {
      const { changes } = await t.run('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?', [hash, user.id, old]);
      if (!changes) throw wrongPassword();
      await t.run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
      return createSession(t, user.id);
    });
    hub.drop(user.id);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, secureOf(req)) });
  })));

  // Admin mode (server/admin.js): a catalog admin enters their password again,
  // and this session may see and clear hymns awaiting permission for an hour.
  // The password tries are the ones every password check shares (5 a minute,
  // 30 a day per account), and a weak admin password can't turn it on.
  r.post('/api/admin/verify', auth(async ({ req, res, user }) => {
    assertAdmin(user, adminIds);
    const { password } = await readJson(req);
    try {
      await confirmPassword(user, password);
    } catch (err) {
      if (err.code === 'wrong_password') await audit(store, { userId: user.id, action: 'admin.verify_failed', targetType: 'user', targetId: String(user.id) });
      throw err;
    }
    const weak = passwordProblem(password, { username: user.username, admin: true });
    if (weak) {
      throw new HttpError(403, `Admin mode needs a stronger password: change yours in Settings first. ${weak.message}`, 'weak_admin_password');
    }
    const now = Date.now();
    await setSessionAdminVerified(store, user.token, now);
    await audit(store, { userId: user.id, action: 'admin.verify', targetType: 'user', targetId: String(user.id), now });
    sendJson(res, 200, { ok: true, admin_mode_until: adminModeUntil({ ...user, adminVerifiedAt: now }, adminIds, now) });
  }));

  // End admin mode on this session (it also ends on its own after an hour, and with the session).
  r.delete('/api/admin/verify', auth(async ({ res, user }) => {
    await setSessionAdminVerified(store, user.token, null);
    sendJson(res, 200, { ok: true, admin_mode_until: null });
  }));

  // "Log out all devices": every session of the user, this one included.
  r.post('/api/sessions/revoke-all', auth(noDemo(async ({ req, res, user }) => {
    const { changes } = await store.run('DELETE FROM sessions WHERE user_id = ?', [user.id]);
    hub.drop(user.id);
    sendJson(res, 200, { ok: true, sessions: Number(changes) }, { 'Set-Cookie': clearCookie(secureOf(req)) });
  })));

  // What belongs to the person goes: memberships, playlists, likes, follows,
  // listening history, settings, sessions, and timings that aren't a church's.
  // What belongs to a church stays with it, without saying who made it.
  r.delete('/api/me', auth(noDemo(async ({ req, res, user }) => {
    // ADMIN_USER_IDS names accounts by id, and SQLite may give a deleted id to the next sign-up.
    if (isAdmin(user, adminIds)) throw new HttpError(409, 'This account manages the catalog (ADMIN_USER_IDS). Take it off that list first.', 'catalog_admin');
    await confirmPassword(user, (await readJson(req)).password);
    await store.tx((t) => deleteAccount(t, Number(user.id)));
    hub.drop(user.id);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie(secureOf(req)) });
  })));
}

/** Delete a user inside a transaction. 409 last_admin if a church would be left without an admin. */
export async function deleteAccount(t, userId) {
  // The account first: nobody joins or makes a church with it meanwhile (lockUser there too).
  await lockUser(t, userId);
  // Sorted, so two deletions lock their shared churches in the same order.
  const orgs = (await t.all('SELECT org_id FROM org_members WHERE user_id = ? UNION SELECT id FROM orgs WHERE created_by = ?', [userId, userId])).map((x) => x.org_id).sort();
  for (const orgId of orgs) {
    if (!(await lockOrg(t, orgId))) continue; // deleted a moment ago
    const member = await t.get('SELECT m.role, o.name FROM org_members m JOIN orgs o ON o.id = m.org_id WHERE m.org_id = ? AND m.user_id = ?', [orgId, userId]);
    if (!member) continue;
    await keepAnAdmin(t, orgId, member, `You are the only admin of ${member.name}: make someone else an admin there, or delete the church, first`);
    await t.run('DELETE FROM org_members WHERE org_id = ? AND user_id = ?', [orgId, userId]);
    await audit(t, { orgId, action: 'member.account_deleted', targetType: 'user', details: { role: member.role } });
  }
  const playlists = (await t.all('SELECT id FROM playlists WHERE owner_id = ?', [userId])).map((p) => p.id);
  if (playlists.length) {
    await t.run(`DELETE FROM search_index WHERE kind = 'playlist' AND ref_id IN (${inList(playlists)})`, playlists);
    await t.run(`DELETE FROM playlists WHERE id IN (${inList(playlists)})`, playlists); // playlist_tracks cascade
  }
  await t.run('DELETE FROM events WHERE user_id = ?', [userId]);
  await t.run('DELETE FROM lyric_timings WHERE created_by = ? AND org_id IS NULL', [userId]);
  // No foreign keys on these: cleared, so a later account with this id (SQLite
  // reuses them) is never shown as the author.
  await t.run('UPDATE audit_log SET user_id = NULL WHERE user_id = ?', [userId]);
  await t.run("UPDATE audit_log SET target_id = NULL WHERE target_type = 'user' AND target_id = ?", [String(userId)]);
  for (const table of ['songs', 'lyric_timings', 'org_invites', 'setlists', 'hymnals']) {
    await t.run(`UPDATE ${table} SET created_by = NULL WHERE created_by = ?`, [userId]);
  }
  await t.run('UPDATE orgs SET created_by = 0 WHERE created_by = ?', [userId]); // NOT NULL
  for (const table of ['sessions', 'liked_tracks', 'liked_sources', 'followed_artists', 'streams', 'generated_playlists', 'user_settings']) {
    await t.run(`DELETE FROM ${table} WHERE user_id = ?`, [userId]);
  }
  await t.run('DELETE FROM rate_limits WHERE key LIKE ? OR key LIKE ?', [`user:${userId}:%`, `scripture:user:${userId}/%`]);
  await t.run('DELETE FROM users WHERE id = ?', [userId]);
}
