// Church routes: orgs, members, invites, setlists, the church demo sign-in. A
// church's songs, lyrics and arrangements are in church-songs.js.
// Owner: Phase 5 (churches, setlists, church demo). Registered by createApp (server/app.js) with the shared context.
//
// Isolation rule (spec 5.2): every route starts with requireRole(), and every
// org-scoped query carries the org in its WHERE. Child rows (setlist items)
// are only reached through a setlist row that matched (id, org_id).
import crypto from 'node:crypto';
import { HttpError, sendJson, readJson } from './http.js';
import { hashPassword, createSession, sessionCookie, rateLimiter, rateLimit, setSessionDemoRole } from './auth.js';
import { audit } from './audit.js';
import { str, int, usfmRef, oneOf } from './validate.js';
import { randomId } from './util.js';
import { inList } from './store.js';
import { referenceName } from '../public/js/bible-ref.js';
import { requireRole, permissionsOf, effectiveRole, lockOrg, lockUser, orgTx, keepAnAdmin, ROLES } from './orgs.js';
import { assertNotDemo, limitKey, resetChurchDemo, isChurchDemo, CHURCH_DEMO_USERNAME, CHURCH_DEMO_PASSWORD, DEMO_ORG_ID, DEMO_SESSION_TTL_MS } from './demo.js';
import { songLanguage, SONG_LANGUAGES, UI_LANGUAGE } from './languages.js';
import { visibleHymnals, orgHymnal, hymnalEntries, slideHymns, hymnalCredit, songOpen } from './hymnals.js';
import { deleteOrg } from './org-wipe.js';
import { SCRIPTS } from '../public/js/translit.js';
import { parseStyle } from '../public/js/backgrounds.js';
import { songSlides, songOptions } from './church-songs.js';
import { LIMITS, bad, notFound, idParam, optionalId, splitLines, firstLine, parseJson } from './church-common.js';

const KINDS = ['song', 'scripture', 'text', 'blank'];

/** A service date: YYYY-MM-DD that is a real day, or null. */
function serviceDate(v) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad('service_date must look like 2026-11-01');
  const d = new Date(`${v}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad('service_date is not a real day');
  return v;
}
// Invites (spec 5.3): a week to use them; one person for admin and leader, a whole team otherwise.
const INVITE_TTL_MS = 7 * 24 * 3600 * 1000;
const INVITE_USES = Object.freeze({ admin: 1, leader: 1, operator: 25, member: 25 });
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const roleParam = (v) => {
  if (!ROLES.includes(v)) throw bad(`role must be one of: ${ROLES.join(', ')}`);
  return v;
};

/**
 * @param {object} ctx { r, store, auth, catalog, scripture, youtube, youtubeDailySearchCap, adminIds, clientIp, isSecure, trustProxy, log }
 *   r: Router (r.get/post/put/patch/delete(pattern, handler)); auth(handler) adds ctx.user or 401s.
 */
export function register({ r, store, auth, catalog, scripture, clientIp, isSecure, trustProxy }) {
  // ---------------- the church demo sign-in ----------------
  // Like "Try the demo" (server/app.js): reset, then sign in, with the same limits and session length.
  const demoLimiter = rateLimiter(store, { name: 'church-demo', limit: 6, windowMs: 60_000 });
  const demoLimiterAll = rateLimiter(store, { name: 'church-demo-all', limit: 60, windowMs: 60_000 });
  r.post('/api/auth/church-demo', async ({ req, res }) => {
    if (!(await demoLimiter(clientIp(req))) || !(await demoLimiterAll('all'))) throw new HttpError(429, 'Too many demo sign-ins, wait a minute', 'rate_limited');
    const { language } = await readJson(req);
    const exists = await store.get('SELECT 1 AS x FROM users WHERE lower(username) = ? AND is_simulated = 0', [CHURCH_DEMO_USERNAME]);
    const passwordHash = exists ? null : await hashPassword(CHURCH_DEMO_PASSWORD);
    const userId = await resetChurchDemo(store, { language: songLanguage(language), passwordHash });
    const token = await createSession(store, userId, { ttlMs: DEMO_SESSION_TTL_MS });
    sendJson(res, 200, { ok: true, org_id: DEMO_ORG_ID },
      { 'Set-Cookie': sessionCookie(token, { secure: isSecure(req, { trustProxy }), maxAgeMs: DEMO_SESSION_TTL_MS }) });
  });

  // ---------------- orgs ----------------
  r.post('/api/orgs', auth(async ({ req, res, user }) => {
    assertNotDemo(user);
    const body = await readJson(req);
    const name = str(body.name, { name: 'name', min: 1, max: 80 });
    const language = songLanguage(body.language, songLanguage(user.language));
    await rateLimit(store, `user:${user.id}:org-create`, { limit: 5, windowSec: 86_400, message: 'Too many churches created today' });
    const id = randomId();
    await store.tx(async (t) => {
      await lockUser(t, user.id);
      const { n } = await t.get('SELECT COUNT(*) AS n FROM org_members WHERE user_id = ?', [user.id]);
      if (Number(n) >= LIMITS.orgsPerUser) throw new HttpError(409, `You can belong to at most ${LIMITS.orgsPerUser} churches`, 'limit_reached');
      const now = Date.now();
      await t.run('INSERT INTO orgs (id, name, default_language, bible_version_id, created_by, created_at) VALUES (?, ?, ?, NULL, ?, ?)', [id, name, language, user.id, now]);
      await t.run("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, 'admin', ?)", [id, user.id, now]);
      await audit(t, { orgId: id, userId: user.id, action: 'org.create', targetType: 'org', targetId: id, details: { name, language } });
    });
    sendJson(res, 201, await orgDto(user, id));
  }));

  r.get('/api/me/orgs', auth(async ({ res, user }) => {
    const rows = await store.all('SELECT o.id, o.name, m.role FROM org_members m JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ?', [user.id]);
    // The church demo only ever sees the demo church.
    const visible = isChurchDemo(user) ? rows.filter((o) => o.id === DEMO_ORG_ID) : rows;
    sendJson(res, 200, visible.map(({ id, name, role }) => ({ id, name, role: effectiveRole(user, id, role) })).sort((a, b) => a.name.localeCompare(b.name)));
  }));

  async function orgDto(user, orgId) {
    const m = await requireRole(store, user, orgId, 'org.view');
    const demo = m.org.id === DEMO_ORG_ID;
    return { ...m.org, hymnal: await orgHymnal(store, m.org), role: m.role, permissions: permissionsOf(m.role, user), is_demo: demo, ...(demo && isChurchDemo(user) ? { can_preview_roles: true } : {}) };
  }

  r.get('/api/orgs/:orgId', auth(async ({ res, user, params }) => {
    sendJson(res, 200, await orgDto(user, params.orgId));
  }));

  r.patch('/api/orgs/:orgId', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.edit');
    const body = await readJson(req);
    const has = (k) => Object.prototype.hasOwnProperty.call(body ?? {}, k);
    if (!has('name') && !has('hymnal_id') && !has('default_language')) throw bad('Nothing to change');
    const name = has('name') ? str(body.name, { name: 'name', min: 1, max: 80 }) : null;
    const language = has('default_language') ? oneOf(body.default_language, SONG_LANGUAGES, { name: 'default_language' }) : null;
    // A hymnal can be picked only once its permission is recorded (spec 5.8).
    let hymnalId;
    if (has('hymnal_id')) {
      hymnalId = body.hymnal_id === null || body.hymnal_id === '' ? null : str(body.hymnal_id, { name: 'hymnal', min: 1, max: 64 });
      if (hymnalId && !(await visibleHymnals(store, m.org_id)).some((h) => h.id === hymnalId)) throw bad('That hymnal isn’t available');
    }
    await rateLimit(store, `${limitKey(user)}:org-edit`, { limit: 60, windowSec: 3600, message: 'Too many changes, try again later' });
    await orgTx(store, user, m.org_id, 'org.edit', async (t, { org: before }) => {
      if (name !== null && name !== before.name) {
        await t.run('UPDATE orgs SET name = ? WHERE id = ?', [name, m.org_id]);
        await audit(t, { orgId: m.org_id, userId: user.id, action: 'org.rename', targetType: 'org', targetId: m.org_id, details: { before: before.name, after: name } });
      }
      if (language !== null && language !== before.default_language) {
        await t.run('UPDATE orgs SET default_language = ? WHERE id = ?', [language, m.org_id]);
        await audit(t, { orgId: m.org_id, userId: user.id, action: 'org.language', targetType: 'org', targetId: m.org_id, details: { before: before.default_language, after: language } });
      }
      if (hymnalId !== undefined && hymnalId !== before.hymnal_id) {
        await t.run('UPDATE orgs SET hymnal_id = ? WHERE id = ?', [hymnalId, m.org_id]);
        await audit(t, { orgId: m.org_id, userId: user.id, action: 'org.hymnal', targetType: 'org', targetId: m.org_id, details: { before: before.hymnal_id, after: hymnalId } });
      }
    });
    sendJson(res, 200, await orgDto(user, m.org_id));
  }));

  // Deleting a church takes its setlists, songs, lyrics, timings, invites and
  // members with it. The body repeats the church's name, so a stray request
  // can't do it. The audit log outlives the church.
  r.delete('/api/orgs/:orgId', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.delete');
    const { name } = await readJson(req);
    await orgTx(store, user, m.org_id, 'org.delete', async (t, { org }) => {
      if (name !== org.name) throw new HttpError(400, 'Type the church’s name exactly to delete it', 'confirm_name');
      const count = async (sql) => Number((await t.get(sql, [m.org_id])).n);
      const details = {
        name: org.name,
        members: await count('SELECT COUNT(*) AS n FROM org_members WHERE org_id = ?'),
        setlists: await count('SELECT COUNT(*) AS n FROM setlists WHERE org_id = ?'),
        songs: await count('SELECT COUNT(*) AS n FROM songs WHERE org_id = ?'),
      };
      await deleteOrg(t, m.org_id);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'org.delete', targetType: 'org', targetId: m.org_id, details });
    });
    sendJson(res, 200, { ok: true });
  }));

  // What happened in the church, newest first, a page at a time (spec 5.6).
  // Names come from the accounts as they are now; a deleted one has no name.
  r.get('/api/orgs/:orgId/audit', auth(async ({ res, user, params, query }) => {
    const m = await requireRole(store, user, params.orgId, 'org.audit');
    const limit = query.get('limit') === null ? 30 : int(query.get('limit'), { name: 'limit', min: 1, max: 100 });
    const before = /^(\d{1,16})\.([A-Za-z0-9_-]{1,64})$/.exec(query.get('before') ?? '');
    if (query.get('before') && !before) throw bad('before is not valid');
    const page = before ? ' AND (a.created_at < ? OR (a.created_at = ? AND a.id < ?))' : '';
    const rows = await store.all(`SELECT a.id, a.user_id, a.action, a.target_type, a.target_id, a.details, a.created_at, u.display_name
      FROM audit_log a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.org_id = ?${page} ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
    [m.org_id, ...(before ? [Number(before[1]), Number(before[1]), before[2]] : []), limit + 1]);
    const shown = rows.slice(0, limit);
    // People an entry is about (a member whose role changed, say).
    const ids = [...new Set(shown.filter((x) => x.target_type === 'user' && /^\d{1,15}$/.test(x.target_id ?? '')).map((x) => Number(x.target_id)))];
    const names = new Map(ids.length ? (await store.all(`SELECT id, display_name FROM users WHERE id IN (${inList(ids)})`, ids)).map((x) => [String(x.id), x.display_name]) : []);
    const last = shown[shown.length - 1];
    sendJson(res, 200, {
      entries: shown.map((x) => ({
        id: x.id, at: Number(x.created_at), action: x.action, who: x.display_name ?? null, is_me: x.user_id !== null && Number(x.user_id) === Number(user.id),
        about: x.target_type === 'user' ? names.get(x.target_id) ?? null : null, details: parseJson(x.details, null),
      })),
      next: rows.length > limit ? `${Number(last.created_at)}.${last.id}` : null,
    });
  }));

  // Numbered hymnals this church may project from (spec 5.8); empty until a
  // hymnal's permission is recorded.
  r.get('/api/orgs/:orgId/hymnals', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.view');
    sendJson(res, 200, await visibleHymnals(store, m.org_id));
  }));

  // One of those hymnals' index, for "Add song → From the hymnbook" (number or title).
  r.get('/api/orgs/:orgId/hymnals/:hymnalId', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.view');
    const hymnal = (await visibleHymnals(store, m.org_id)).find((x) => x.id === params.hymnalId);
    if (!hymnal) throw notFound('Hymnal not found');
    const entries = (await hymnalEntries(store, hymnal.id));
    // A hymnal's own church songs are its church's; another church sees only global ones (never reached today).
    const own = await store.all(`SELECT id FROM songs WHERE org_id IS NOT NULL AND org_id <> ? AND id IN (SELECT song_id FROM hymnal_entries WHERE hymnal_id = ?)`, [m.org_id, hymnal.id]);
    const hidden = new Set(own.map((x) => x.id));
    const credit = hymnalCredit(await store.get('SELECT credit, license, license_url FROM hymnals WHERE id = ?', [hymnal.id]));
    sendJson(res, 200, { id: hymnal.id, name: hymnal.name, language: hymnal.language, credit, entries: entries.filter((e) => !hidden.has(e.song_id)) });
  }));

  // Members see names and roles only, within their own church (spec 5.5). Admins
  // also get each member's user id, which the member-management routes take.
  r.get('/api/orgs/:orgId/members', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.view');
    const manager = permissionsOf(m.role, user).includes('members.manage');
    const rows = await store.all('SELECT u.id, u.display_name, m.role FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = ?', [m.org_id]);
    const rank = (role) => ROLES.indexOf(role);
    sendJson(res, 200, rows.map((x) => ({ ...(manager ? { id: Number(x.id) } : {}), display_name: x.display_name, role: x.role, is_me: Number(x.id) === Number(user.id) }))
      .sort((a, b) => rank(a.role) - rank(b.role) || a.display_name.localeCompare(b.display_name)));
  }));

  // ---------------- member management (spec 5.2, 5.6) ----------------
  /** A member of this org by user id ('me' = the caller), found by org AND user, or 404. */
  async function memberRow(q, orgId, raw, user) {
    const id = raw === 'me' ? Number(user.id) : /^[1-9]\d{0,15}$/.test(String(raw)) ? Number(raw) : null;
    const row = id ? await q.get('SELECT user_id, role FROM org_members WHERE org_id = ? AND user_id = ?', [orgId, id]) : null;
    if (!row) throw notFound('Member not found');
    return { userId: Number(row.user_id), role: row.role };
  }

  r.patch('/api/orgs/:orgId/members/:userId', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'members.manage');
    const role = roleParam((await readJson(req)).role);
    const changed = await orgTx(store, user, m.org_id, 'members.manage', async (t) => {
      const target = await memberRow(t, m.org_id, params.userId, user);
      if (target.role === role) return { user_id: target.userId, role };
      if (role !== 'admin') await keepAnAdmin(t, m.org_id, target);
      await t.run('UPDATE org_members SET role = ? WHERE org_id = ? AND user_id = ?', [role, m.org_id, target.userId]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'member.role', targetType: 'user', targetId: String(target.userId), details: { before: target.role, after: role } });
      return { user_id: target.userId, role };
    });
    sendJson(res, 200, changed);
  }));

  // An admin removes someone, or anyone leaves ('me'). The shared demo does neither.
  r.delete('/api/orgs/:orgId/members/:userId', auth(async ({ res, user, params }) => {
    assertNotDemo(user);
    const self = params.userId === 'me' || params.userId === String(user.id);
    const m = await requireRole(store, user, params.orgId, self ? 'org.view' : 'members.manage');
    await orgTx(store, user, m.org_id, self ? 'org.view' : 'members.manage', async (t) => {
      const target = await memberRow(t, m.org_id, self ? 'me' : params.userId, user);
      await keepAnAdmin(t, m.org_id, target);
      await t.run('DELETE FROM org_members WHERE org_id = ? AND user_id = ?', [m.org_id, target.userId]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: self ? 'member.leave' : 'member.remove', targetType: 'user', targetId: String(target.userId), details: { role: target.role } });
    });
    sendJson(res, 200, { ok: true });
  }));

  // ---------------- invites (spec 5.3) ----------------
  const inviteDto = (x) => ({
    id: x.id, role: x.role, created_at: Number(x.created_at), expires_at: Number(x.expires_at), max_uses: Number(x.max_uses), uses: Number(x.uses),
  });

  r.post('/api/orgs/:orgId/invites', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'members.manage');
    assertNotDemo(user);
    const role = roleParam((await readJson(req)).role);
    await rateLimit(store, `user:${user.id}:invite-create`, { limit: 30, windowSec: 86_400, message: 'Too many invites made today, try again tomorrow' });
    // 32 random bytes; only the hash is kept, so the link can be shown this once.
    const token = crypto.randomBytes(32).toString('base64url');
    const now = Date.now();
    const row = { id: randomId(), role, created_at: now, expires_at: now + INVITE_TTL_MS, max_uses: INVITE_USES[role], uses: 0 };
    await orgTx(store, user, m.org_id, 'members.manage', async (t) => {
      const { n } = await t.get('SELECT COUNT(*) AS n FROM org_invites WHERE org_id = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses', [m.org_id, now]);
      if (Number(n) >= LIMITS.openInvitesPerOrg) throw new HttpError(409, `A church can have at most ${LIMITS.openInvitesPerOrg} open invites: revoke some first`, 'limit_reached');
      await t.run('INSERT INTO org_invites (id, org_id, role, token_hash, created_by, created_at, expires_at, max_uses, uses) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0)',
        [row.id, m.org_id, role, sha256(token), user.id, now, row.expires_at, row.max_uses]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'invite.create', targetType: 'invite', targetId: row.id, details: { role, max_uses: row.max_uses, expires_at: row.expires_at } });
    });
    sendJson(res, 201, { ...inviteDto(row), token, path: `/#/join/${token}` });
  }));

  // Open invites only (not revoked, expired or used up); tokens are never shown again.
  r.get('/api/orgs/:orgId/invites', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'members.manage');
    const rows = await store.all('SELECT id, role, created_at, expires_at, max_uses, uses FROM org_invites WHERE org_id = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses',
      [m.org_id, Date.now()]);
    sendJson(res, 200, rows.map(inviteDto).sort((a, b) => b.created_at - a.created_at));
  }));

  r.delete('/api/orgs/:orgId/invites/:id', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'members.manage');
    const id = idParam(params.id, 'Invite not found');
    await orgTx(store, user, m.org_id, 'members.manage', async (t) => {
      const { changes } = await t.run('UPDATE org_invites SET revoked_at = ? WHERE id = ? AND org_id = ? AND revoked_at IS NULL', [Date.now(), id, m.org_id]);
      if (!changes) throw notFound('Invite not found');
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'invite.revoke', targetType: 'invite', targetId: id });
    });
    sendJson(res, 200, { ok: true });
  }));

  // Every failure gives the same answer, so a link reveals nothing about why it doesn't work.
  const inviteInvalid = () => new HttpError(404, 'This invite link isn’t valid. Ask your church’s admin for a new one.', 'invite_invalid');
  r.post('/api/invites/redeem', auth(async ({ req, res, user }) => {
    assertNotDemo(user);
    const message = 'Too many invite attempts, try again in an hour';
    await rateLimit(store, `ip:${clientIp(req)}:invite-redeem`, { limit: 10, windowSec: 3600, message });
    await rateLimit(store, `user:${user.id}:invite-redeem`, { limit: 10, windowSec: 3600, message });
    const { token } = await readJson(req);
    if (typeof token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw inviteInvalid();
    // Looked up by hash: the token itself is never compared or stored.
    const joined = await store.tx(async (t) => {
      const now = Date.now();
      await lockUser(t, user.id);
      const inv = await t.get('SELECT id, org_id, role FROM org_invites WHERE token_hash = ? AND revoked_at IS NULL AND expires_at > ? AND uses < max_uses', [sha256(token), now]);
      if (!inv || !(await lockOrg(t, inv.org_id))) throw inviteInvalid();
      const existing = await t.get('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?', [inv.org_id, user.id]);
      if (existing) return { org_id: inv.org_id, role: existing.role, already_member: true }; // the invite isn't used up
      const { n } = await t.get('SELECT COUNT(*) AS n FROM org_members WHERE user_id = ?', [user.id]);
      if (Number(n) >= LIMITS.orgsPerUser) throw new HttpError(409, `You can belong to at most ${LIMITS.orgsPerUser} churches`, 'limit_reached');
      // The same person redeeming twice at once (a double click, two tabs): the
      // second insert waits for the first and finds the membership there.
      const added = await t.run('INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT (org_id, user_id) DO NOTHING',
        [inv.org_id, user.id, inv.role, now]);
      if (!added.changes) {
        const member = await t.get('SELECT role FROM org_members WHERE org_id = ? AND user_id = ?', [inv.org_id, user.id]);
        return { org_id: inv.org_id, role: member?.role ?? inv.role, already_member: true };
      }
      // Counted with a guard, so two people taking the last use at once can't both get in
      // (the loser's transaction rolls back, membership included).
      const { changes } = await t.run('UPDATE org_invites SET uses = uses + 1 WHERE id = ? AND uses < max_uses AND revoked_at IS NULL', [inv.id]);
      if (!changes) throw inviteInvalid();
      await audit(t, { orgId: inv.org_id, userId: user.id, action: 'invite.redeem', targetType: 'invite', targetId: inv.id, details: { role: inv.role } });
      return { org_id: inv.org_id, role: inv.role, already_member: false };
    });
    const org = await store.get('SELECT name FROM orgs WHERE id = ?', [joined.org_id]);
    sendJson(res, 200, { ...joined, name: org?.name ?? '' });
  }));

  // ---------------- the church demo's role preview (spec 5.7) ----------------
  // Stored on this session only; requireRole() honours it only for the church
  // demo in the demo church, so it can never raise anyone's rights elsewhere.
  r.put('/api/orgs/:orgId/demo-role', auth(async ({ req, res, user, params }) => {
    if (!isChurchDemo(user) || params.orgId !== DEMO_ORG_ID) throw new HttpError(403, 'Only the church demo can preview roles', 'forbidden_role');
    const role = roleParam((await readJson(req)).role);
    const demoRole = role === 'admin' ? null : role;
    await setSessionDemoRole(store, user.token, demoRole);
    sendJson(res, 200, await orgDto({ ...user, demoRole }, DEMO_ORG_ID));
  }));

  // ---------------- setlists ----------------
  // The editor saves after every change.
  const setlistLimit = (user) => rateLimit(store, `${limitKey(user)}:setlist-edit`, { limit: 600, windowSec: 3600, message: 'Too many changes, try again later' });

  /** The setlist row, found by id AND org, or 404. */
  async function setlistRow(q, orgId, id) {
    const row = await q.get('SELECT id, name, service_date, slide_style, updated_at FROM setlists WHERE id = ? AND org_id = ?', [idParam(id, 'Setlist not found'), orgId]);
    if (!row) throw notFound('Setlist not found');
    return row;
  }

  /** A setlist's saved slide background ({ bg, dim }, public/js/backgrounds.js), or null for plain black. */
  const storedStyle = (v) => (v ? parseStyle(parseJson(v, null)) : null);

  /** A setlist with its items, each with a title to show. */
  async function setlistDto(orgId, id) {
    const s = await setlistRow(store, orgId, id);
    const items = await store.all(`SELECT i.id, i.position, i.kind, i.song_id, i.arrangement_id, i.source_id, i.usfm_ref, i.text, i.script
      FROM setlist_items i JOIN setlists s ON s.id = i.setlist_id WHERE i.setlist_id = ? AND s.org_id = ? ORDER BY i.position`, [s.id, orgId]);
    const songIds = [...new Set(items.filter((i) => i.song_id).map((i) => i.song_id))];
    const open = songOpen('s', [orgId]);
    const songs = new Map(songIds.length
      ? (await store.all(`SELECT s.id, s.title, s.artist, s.language, s.org_id FROM songs s WHERE s.id IN (${inList(songIds)}) AND (s.org_id IS NULL OR s.org_id = ?) AND ${open.sql}`, [...songIds, orgId, ...open.params])).map((x) => [x.id, x])
      : []);
    // Which songs have Nepali words, so the editor offers Devanagari / Roman / both for them.
    const nepali = new Set(songIds.length
      ? (await store.all(`SELECT DISTINCT song_id FROM song_sections WHERE song_id IN (${inList(songIds)}) AND language = 'ne' AND (org_id IS NULL OR org_id = ?)`, [...songIds, orgId])).map((x) => x.song_id)
      : []);
    // What each song offers the editor's options dialog: its arrangements and recordings.
    const options = await songOptions(store, catalog, orgId, [...songs.keys()]);
    return {
      id: s.id, name: s.name, service_date: s.service_date, updated_at: Number(s.updated_at), style: storedStyle(s.slide_style),
      items: items.map((i) => {
        const song = i.song_id ? songs.get(i.song_id) : null;
        const title = i.kind === 'song' ? song?.title ?? '' : i.kind === 'scripture' ? referenceName(i.usfm_ref) : i.kind === 'text' ? firstLine(i.text) : '';
        return {
          id: i.id, kind: i.kind, title, song_id: i.song_id, arrangement_id: i.arrangement_id, source_id: i.source_id, usfm_ref: i.usfm_ref, text: i.text,
          ...(i.kind === 'song' ? { artist: song?.artist ?? '', org_song: !!song?.org_id, missing: !song, script: i.script ?? null, nepali: nepali.has(i.song_id), ...(options.get(i.song_id) ?? { arrangements: [], sources: [] }) } : {}),
        };
      }),
    };
  }

  r.get('/api/orgs/:orgId/setlists', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.view');
    const rows = await store.all(`SELECT s.id, s.name, s.service_date, s.updated_at, (SELECT COUNT(*) FROM setlist_items i WHERE i.setlist_id = s.id) AS item_count
      FROM setlists s WHERE s.org_id = ?`, [m.org_id]);
    // Newest service first, undated ones last; sorted here so both databases agree.
    rows.sort((a, b) => (b.service_date || '').localeCompare(a.service_date || '') || Number(b.updated_at) - Number(a.updated_at));
    sendJson(res, 200, rows.map((x) => ({ id: x.id, name: x.name, service_date: x.service_date, updated_at: Number(x.updated_at), item_count: Number(x.item_count) })));
  }));

  r.post('/api/orgs/:orgId/setlists', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'setlist.edit');
    const body = await readJson(req);
    const name = str(body.name, { name: 'name', min: 1, max: 100 });
    const date = serviceDate(body.service_date);
    const id = randomId();
    await setlistLimit(user);
    await orgTx(store, user, m.org_id, 'setlist.edit', async (t) => {
      const { n } = await t.get('SELECT COUNT(*) AS n FROM setlists WHERE org_id = ?', [m.org_id]);
      if (Number(n) >= LIMITS.setlistsPerOrg) throw new HttpError(409, `A church can keep at most ${LIMITS.setlistsPerOrg} setlists`, 'limit_reached');
      await t.run('INSERT INTO setlists (id, org_id, name, service_date, created_by, updated_at) VALUES (?, ?, ?, ?, ?, ?)', [id, m.org_id, name, date, user.id, Date.now()]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'setlist.create', targetType: 'setlist', targetId: id, details: { name, service_date: date } });
    });
    sendJson(res, 201, await setlistDto(m.org_id, id));
  }));

  r.get('/api/orgs/:orgId/setlists/:id', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.view');
    sendJson(res, 200, await setlistDto(m.org_id, params.id));
  }));

  r.patch('/api/orgs/:orgId/setlists/:id', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'setlist.edit');
    const body = await readJson(req);
    const set = {};
    if ('name' in body) set.name = str(body.name, { name: 'name', min: 1, max: 100 });
    if ('service_date' in body) set.service_date = serviceDate(body.service_date);
    // The slides' background: { bg, dim } from public/js/backgrounds.js, or null for plain black.
    if ('style' in body) {
      const style = body.style === null ? null : parseStyle(body.style);
      if (body.style !== null && !style) throw bad('style must be { bg, dim } with a known background');
      set.slide_style = style ? JSON.stringify(style) : null;
    }
    if (!Object.keys(set).length) throw bad('Nothing to change: send name, service_date or style');
    await setlistLimit(user);
    await orgTx(store, user, m.org_id, 'setlist.edit', async (t) => {
      const before = await setlistRow(t, m.org_id, params.id);
      const cols = Object.keys(set);
      await t.run(`UPDATE setlists SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND org_id = ?`,
        [...cols.map((c) => set[c]), Date.now(), before.id, m.org_id]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'setlist.update', targetType: 'setlist', targetId: before.id,
        details: { before: Object.fromEntries(cols.map((c) => [c, before[c] ?? null])), after: set } });
    });
    sendJson(res, 200, await setlistDto(m.org_id, params.id));
  }));

  r.delete('/api/orgs/:orgId/setlists/:id', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'setlist.edit');
    await setlistLimit(user);
    await orgTx(store, user, m.org_id, 'setlist.edit', async (t) => {
      const s = await setlistRow(t, m.org_id, params.id);
      await t.run('DELETE FROM setlist_items WHERE setlist_id IN (SELECT id FROM setlists WHERE id = ? AND org_id = ?)', [s.id, m.org_id]);
      await t.run('DELETE FROM setlists WHERE id = ? AND org_id = ?', [s.id, m.org_id]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'setlist.delete', targetType: 'setlist', targetId: s.id, details: { name: s.name } });
    });
    sendJson(res, 200, { ok: true });
  }));

  /**
   * Check a client's item list against this org's data; returns clean rows.
   * What the setlist already holds (`saved`) may have gone since: a hymn taken
   * out of its hymnal, an order or a recording that moved. That never stops the
   * rest from being edited: such a song stays, shown as missing, and such a
   * pick goes back to the usual one. Anything newly sent must be there.
   */
  async function cleanItems(q, orgId, items, saved = []) {
    if (!Array.isArray(items)) throw bad('items must be a list');
    if (items.length > LIMITS.itemsPerSetlist) throw bad(`A setlist can hold at most ${LIMITS.itemsPerSetlist} items`);
    const rows = items.map((it, i) => {
      if (!it || typeof it !== 'object') throw bad(`items[${i}] must be an object`);
      const kind = it.kind;
      if (!KINDS.includes(kind)) throw bad(`items[${i}].kind must be one of: ${KINDS.join(', ')}`);
      const row = { kind, song_id: null, arrangement_id: null, source_id: null, usfm_ref: null, text: null, script: null };
      if (kind === 'song') {
        row.song_id = optionalId(it.song_id, `items[${i}].song_id`);
        if (!row.song_id) throw bad(`items[${i}].song_id is required`);
        row.arrangement_id = optionalId(it.arrangement_id, `items[${i}].arrangement_id`);
        row.source_id = optionalId(it.source_id, `items[${i}].source_id`);
        // Nepali words on the slides: Devanagari, Roman letters or both (null = as written).
        row.script = it.script == null || it.script === '' ? null : oneOf(it.script, SCRIPTS, { name: `items[${i}].script` });
      } else if (kind === 'scripture') {
        row.usfm_ref = usfmRef(it.usfm_ref, { name: `items[${i}].usfm_ref` });
      } else if (kind === 'text') {
        row.text = str(it.text, { name: `items[${i}].text`, min: 1, max: LIMITS.textChars, multiline: true });
        if (splitLines(row.text).length > 12) throw bad(`items[${i}].text can have at most 12 lines`);
      }
      return row;
    });
    // Songs must be global or this church's; arrangements and sources must belong to that song (and be visible).
    const ids = (key) => [...new Set(rows.map((x) => x[key]).filter(Boolean))];
    const songIds = ids('song_id');
    if (songIds.length) {
      const open = songOpen('s', [orgId]);
      const ok = new Set((await q.all(`SELECT s.id FROM songs s WHERE s.id IN (${inList(songIds)}) AND (s.org_id IS NULL OR s.org_id = ?) AND ${open.sql}`, [...songIds, orgId, ...open.params])).map((x) => x.id));
      for (const x of saved) ok.add(x.song_id);
      const i = rows.findIndex((x) => x.song_id && !ok.has(x.song_id));
      if (i >= 0) throw bad(`items[${i}].song_id: song not found`);
    }
    /** A pick that isn't (any more) one of that song's: null if it was saved with it, else 400. */
    const checkPicks = (key, songOf, message) => rows.forEach((x, i) => {
      if (!x[key] || songOf.get(x[key]) === x.song_id) return;
      if (!saved.some((was) => was.song_id === x.song_id && was[key] === x[key])) throw bad(`items[${i}].${key}: ${message}`);
      x[key] = null;
    });
    const arrIds = ids('arrangement_id');
    if (arrIds.length) {
      const songOf = new Map((await q.all(`SELECT id, song_id FROM song_arrangements WHERE id IN (${inList(arrIds)}) AND (org_id IS NULL OR org_id = ?)`, [...arrIds, orgId])).map((x) => [x.id, x.song_id]));
      checkPicks('arrangement_id', songOf, 'arrangement not found for that song');
    }
    const srcIds = ids('source_id');
    if (srcIds.length) {
      const songOf = new Map((await q.all(`SELECT id, song_id FROM song_sources WHERE id IN (${inList(srcIds)})`, srcIds)).map((x) => [x.id, x.song_id]));
      checkPicks('source_id', songOf, 'source not found for that song');
    }
    return rows;
  }

  r.put('/api/orgs/:orgId/setlists/:id/items', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'setlist.edit');
    const { items } = await readJson(req);
    await setlistLimit(user);
    await orgTx(store, user, m.org_id, 'setlist.edit', async (t) => {
      const s = await setlistRow(t, m.org_id, params.id);
      await t.run('UPDATE setlists SET updated_at = ? WHERE id = ? AND org_id = ?', [Date.now(), s.id, m.org_id]);
      const saved = await t.all('SELECT song_id, arrangement_id, source_id FROM setlist_items WHERE setlist_id = ?', [s.id]);
      const rows = await cleanItems(t, m.org_id, items, saved);
      await t.run('DELETE FROM setlist_items WHERE setlist_id = ?', [s.id]);
      for (const [pos, x] of rows.entries()) {
        await t.run('INSERT INTO setlist_items (id, setlist_id, position, kind, song_id, arrangement_id, source_id, usfm_ref, text, script) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          [randomId(), s.id, pos, x.kind, x.song_id, x.arrangement_id, x.source_id, x.usfm_ref, x.text, x.script]);
      }
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'setlist.items.replace', targetType: 'setlist', targetId: s.id,
        details: { name: s.name, before: saved.length, after: rows.length, kinds: rows.map((x) => x.kind) } });
    });
    sendJson(res, 200, await setlistDto(m.org_id, params.id));
  }));

  // ---------------- slides (for the Present dialog) ----------------
  r.get('/api/orgs/:orgId/setlists/:id/slides', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'projection.run');
    const s = await setlistDto(m.org_id, params.id);
    const hymns = await slideHymns(store, m.org);
    const items = [];
    for (const [i, it] of s.items.entries()) {
      const base = { id: it.id, kind: it.kind, title: it.title, slides: [], source: null, hasTimings: false };
      if (it.kind === 'song') {
        items.push({ ...base, ...(await songSlides(store, m.org_id, it, hymns)), id: it.id, kind: it.kind });
      } else if (it.kind === 'scripture') {
        const p = await scripture.getPassage({ usfm: it.usfm_ref, language: UI_LANGUAGE });
        const reference = p.reference || referenceName(it.usfm_ref);
        const attribution = p.version ? [p.version.abbreviation || p.version.title, p.version.copyright].filter(Boolean).join(' · ') : null;
        items.push({ ...base, title: reference, slides: [{ id: `scripture-${i}`, label: reference, lines: [p.text || reference], attribution }] });
      } else if (it.kind === 'text') {
        items.push({ ...base, slides: [{ id: `text-${i}`, label: 'text', lines: splitLines(it.text) }] });
      } else {
        items.push({ ...base, slides: [{ id: `blank-${i}`, label: 'blank', lines: [] }] });
      }
    }
    sendJson(res, 200, { setlist: { id: s.id, name: s.name, service_date: s.service_date }, style: s.style, items });
  }));
}
