// Hymns awaiting permission (copyright_status pending_permission): nobody but a
// catalog admin in admin mode may read them, and only in the hymnbook. Every
// other way in (no session, a listener, an admin who hasn't re-entered their
// password, search, songs, sources, churches, setlists and slides, the static
// files) gets 401, 404 or a list without them. Also: admin mode itself, the
// status toggle and its guards, and the password and login rules around it.
//
// The words here are placeholders written for these tests, each with a marker
// word that must never show up in a response it isn't meant for.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { startTestServer, signup, client, login } from './helpers.js';
import { importHymnal, checkHymnal, hymnSongId } from '../server/hymnal-import.js';
import { verifyPassword, needsRehash, verifyNothing, hashPassword } from '../server/auth.js';
import { passwordProblem, ADMIN_MIN_LENGTH } from '../server/password-policy.js';
import { adminModeUntil, inAdminMode, ADMIN_MODE_MS } from '../server/admin.js';
import { cleared } from '../server/hymnals.js';

const MARK = { p1: 'zephyrquill', p2: 'quorvexline', p3: 'scriptaxon', m2: 'vexmiraword' };
const CREDIT = 'Placeholder words written for Ainos tests (not a real hymnal).';
const pendingFile = () => ({
  id: 'test-pending', name: 'Test Pending Hymnal', language: 'ne', credit: CREDIT,
  hymnal_source: 'Test Pending Hymnal', copyright_status: 'pending_permission', // every hymn, and no permission note
  hymns: [
    { number: 1, title: 'परीक्षण भजन एक', lyricist: 'परीक्षण लेखक', lyrics: `पद १\nपहिलो हरफ ${MARK.p1}\nदोस्रो हरफ\n\nकोरस\nकोरसको हरफ` },
    { number: 2, title: 'Quorvex परीक्षण', category: 'korus', translator: 'परीक्षण अनुवादक', lyrics: `एउटै हरफ ${MARK.p2}\nअर्को हरफ` },
    { number: 3, title: 'परीक्षण पद', category: 'scripture', scripture_reference: 'मत्ती ६:९–१३', lyrics: `पद १\n${MARK.p3} हरफ\nअर्को हरफ` },
  ],
});
const mixedFile = () => ({
  id: 'test-mixed', name: 'Test Mixed Hymnal', language: 'ne', permission: 'Test fixture only; never imported into production.', credit: CREDIT,
  hymns: [
    { number: 1, title: 'खुला परीक्षण भजन', copyright_status: 'public_domain', lyrics: 'पद १\nखुला हरफ openmarker\nअर्को खुला हरफ' },
    { number: 2, title: 'Vexmira परीक्षण', copyright_status: 'pending_permission', lyrics: `पद १\nथुनिएको हरफ ${MARK.m2}\nअर्को हरफ` },
    { number: 3, title: 'खुला परीक्षण तीन', copyright_status: 'public_domain', lyrics: 'पद १\nतेस्रो खुला हरफ\nअर्को हरफ' },
  ],
});
const P = [1, 2, 3].map((n) => hymnSongId('test-pending', n));
const M = [1, 2, 3].map((n) => hymnSongId('test-mixed', n));
const HELD = [...P, M[1]];
const ADMIN_PASSWORD = 'pending admin long passphrase';
const WEAK_ADMIN_PASSWORD = 'short pw 1234'; // fine for a listener, under ADMIN_MIN_LENGTH

let srv, store, adminId, admin, weakAdmin, listener, anon, orgId;

/** What of the held hymns (ids, words) a response gives away. */
const leaks = (r) => [...HELD, ...Object.values(MARK)].filter((x) => r.text.includes(x));
const noLeaks = (r, what) => assert.deepEqual(leaks(r), [], `${what} gives away a held hymn`);
const setStatus = (c, id, status, headers) => c.putJsonWith(`/api/admin/songs/${id}/copyright-status`, { status }, headers);

/** client() plus a JSON PUT with headers of its own (cross-site checks). */
function richClient(c) {
  return Object.assign(c, {
    async putJsonWith(url, body, headers = {}) {
      const res = await fetch(srv.base + url, { method: 'PUT', headers: { 'Content-Type': 'application/json', ...(c.cookie ? { Cookie: c.cookie } : {}), ...headers }, body: JSON.stringify(body) });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* not json */ }
      return { status: res.status, json, text };
    },
  });
}

before(async () => {
  srv = await startTestServer({
    prepare: (dataDir) => {
      const db = new DatabaseSync(path.join(dataDir, 'ainos.db'), { readOnly: true });
      try { adminId = db.prepare('SELECT MAX(id) AS n FROM users').get().n + 1; } finally { db.close(); }
      return { adminUserIds: `${adminId},${adminId + 1}` };
    },
  });
  store = srv.app.store;
  admin = richClient(await signup(srv.base, 'pend-admin', ADMIN_PASSWORD));
  weakAdmin = richClient(await signup(srv.base, 'pend-weak', WEAK_ADMIN_PASSWORD));
  assert.equal((await admin.get('/api/me')).json.id, adminId);
  assert.equal((await weakAdmin.get('/api/me')).json.id, adminId + 1);
  listener = richClient(await signup(srv.base, 'pend-listener'));
  anon = richClient(client(srv.base));
  assert.deepEqual(await importHymnal(store, pendingFile(), { now: 1 }), { id: 'test-pending', name: 'Test Pending Hymnal', hymns: 3, added: 3, updated: 0, removed: 0, pending: 3, keptRestricted: 0, wasPublic: false, isPublic: false, heldHidden: false });
  assert.equal((await importHymnal(store, mixedFile(), { now: 1 })).pending, 1);
  // A recording on an open hymn and on a held one (GET /api/sources/:id).
  const track = (await store.get('SELECT id FROM tracks ORDER BY id LIMIT 1')).id;
  await store.run("INSERT INTO song_sources (id, song_id, source, track_id) VALUES ('src-open', ?, 'ainos', ?), ('src-held', ?, 'ainos', ?)", [M[0], track, M[1], track]);
  // The listener's church, for the hymnbook picker, setlists and slides.
  orgId = (await listener.post('/api/orgs', { name: 'Pending Test Church' })).json.id;
  assert.ok(orgId);
});
after(() => srv.close());

// Tests turn admin mode on more often than a person could: each try starts with
// the account's password-try counters cleared (the limit itself is tested below).
const forgetTries = (userId) => store.run('DELETE FROM rate_limits WHERE key LIKE ?', [`user:${userId}:password/%`]);
const turnOn = async (c, password = ADMIN_PASSWORD) => {
  await forgetTries((await c.get('/api/me')).json.id);
  return c.post('/api/admin/verify', { password });
};

test('no session: every hymnbook, song, search and admin route is 401', async () => {
  for (const url of ['/api/hymnals', '/api/hymnals/test-pending', '/api/hymnals/test-pending/hymns/1', '/api/hymnals/test-mixed/hymns/2',
    `/api/songs/${P[0]}`, `/api/songs/${M[1]}/scripture`, `/api/search?q=${MARK.p1}`, '/api/sources/src-held', `/api/orgs/${orgId}/hymnals`]) {
    const r = await anon.get(url);
    assert.equal(r.status, 401, url);
    noLeaks(r, url);
  }
  assert.equal((await anon.post('/api/admin/verify', { password: ADMIN_PASSWORD })).status, 401);
  assert.equal((await anon.del('/api/admin/verify')).status, 401);
  assert.equal((await setStatus(anon, P[0], 'public_domain')).status, 401);
  // A forged session cookie is no session.
  const forged = await fetch(`${srv.base}/api/hymnals/test-pending/hymns/1`, { headers: { Cookie: `ainos_session=${'x'.repeat(43)}` } });
  assert.equal(forged.status, 401);
  const long = await fetch(`${srv.base}/api/hymnals`, { headers: { Cookie: `ainos_session=${'x'.repeat(5000)}` } });
  assert.equal(long.status, 401);
});

/** What a listener, or an admin outside admin mode, must see: the held hymns aren't there. */
async function seesNothingHeld(c, who) {
  const shelf = await c.get('/api/hymnals');
  assert.equal(shelf.status, 200);
  noLeaks(shelf, `${who}: the shelf`);
  assert.deepEqual(shelf.json.map((x) => x.id), ['test-mixed'], `${who}: a hymnal of only held hymns, without a permission note, isn't listed`);
  assert.equal(shelf.json[0].entries, 2);
  assert.equal(shelf.json[0].pending, undefined);
  assert.equal(shelf.json[0].public, undefined);

  assert.equal((await c.get('/api/hymnals/test-pending')).status, 404);
  const book = await c.get('/api/hymnals/test-mixed');
  assert.deepEqual(book.json.entries.map((e) => e.number), [1, 3]);
  assert.ok(book.json.entries.every((e) => e.status === undefined));
  noLeaks(book, `${who}: the index`);

  for (const n of [1, 2, 3]) assert.equal((await c.get(`/api/hymnals/test-pending/hymns/${n}`)).status, 404, `${who}: pending hymn ${n}`);
  const held = await c.get('/api/hymnals/test-mixed/hymns/2');
  assert.equal(held.status, 404);
  noLeaks(held, `${who}: a held hymn`);
  const one = await c.get('/api/hymnals/test-mixed/hymns/1');
  assert.equal(one.status, 200);
  assert.equal(one.json.next, 3, 'paging steps over the held hymn');
  assert.equal(one.json.admin_only, undefined);
  noLeaks(one, `${who}: the hymn before it`);
  assert.equal((await c.get('/api/hymnals/test-mixed/hymns/3')).json.prev, 1);

  // The song routes, recordings and search: as if the held hymns weren't there.
  for (const id of HELD) {
    for (const url of [`/api/songs/${id}`, `/api/songs/${id}/scripture`]) assert.equal((await c.get(url)).status, 404, `${who}: ${url}`);
  }
  assert.equal((await c.get(`/api/songs/${M[0]}`)).status, 200);
  assert.equal((await c.get('/api/sources/src-open')).status, 200);
  assert.equal((await c.get('/api/sources/src-held')).status, 404);
  assert.equal((await c.get('/api/sources/src-held/timings')).status, 404);
  const tracks = await c.get('/api/tracks?ids=yt:src-held');
  noLeaks(tracks, `${who}: tracks`);

  const found = await c.get('/api/search?q=openmarker');
  assert.ok(found.text.includes(M[0]), `${who}: search finds an open hymn by its words`);
  for (const q of [MARK.p1, MARK.p2, MARK.p3, MARK.m2, 'Quorvex', 'Vexmira', '2', 'भजन २', 'परीक्षण']) {
    const r = await c.get(`/api/search?q=${encodeURIComponent(q)}`);
    assert.equal(r.status, 200);
    noLeaks(r, `${who}: search "${q}"`);
  }
}

test('a listener sees no held hymn anywhere, and may not change one', async () => {
  await seesNothingHeld(listener, 'listener');
  const me = (await listener.get('/api/me')).json;
  assert.equal(me.is_admin, false);
  assert.equal(me.admin_mode_until, null);
  const verify = await turnOn(listener, 'correct horse battery');
  assert.equal(verify.status, 403);
  assert.equal(verify.json.error.code, 'not_admin');
  assert.equal((await setStatus(listener, M[1], 'public_domain')).status, 403);
  assert.equal((await store.get('SELECT copyright_status FROM songs WHERE id = ?', [M[1]])).copyright_status, 'pending_permission');
});

test('a church sees no held hymn in its hymnbook picker, setlists or slides', async () => {
  const picker = await listener.get(`/api/orgs/${orgId}/hymnals`);
  assert.equal(picker.status, 200);
  assert.ok(!picker.json.some((x) => x.id === 'test-pending'));
  noLeaks(picker, 'the picker');
  assert.equal((await listener.get(`/api/orgs/${orgId}/hymnals/test-pending`)).status, 404);
  const index = await listener.get(`/api/orgs/${orgId}/hymnals/test-mixed`);
  assert.deepEqual(index.json.entries.map((e) => e.number), [1, 3]);
  noLeaks(index, 'the picker index');

  const setlist = (await listener.post(`/api/orgs/${orgId}/setlists`, { name: 'Sunday' })).json;
  const put = (items) => listener.putJson(`/api/orgs/${orgId}/setlists/${setlist.id}/items`, { items });
  for (const id of HELD) {
    const r = await put([{ kind: 'song', song_id: id }]);
    assert.equal(r.status, 400, `a held hymn can't go on a setlist: ${r.text}`);
  }
  // On the setlist while it was open, then held again: its words leave the slides.
  const admin2 = admin;
  assert.equal((await turnOn(admin2)).status, 200);
  assert.equal((await setStatus(admin2, M[1], 'public_domain')).status, 200);
  assert.equal((await put([{ kind: 'song', song_id: M[0] }, { kind: 'song', song_id: M[1] }])).status, 200);
  assert.ok((await listener.get(`/api/orgs/${orgId}/setlists/${setlist.id}/slides`)).text.includes(MARK.m2), 'shown while it is open');
  assert.equal((await setStatus(admin2, M[1], 'pending_permission')).status, 200);
  const slides = await listener.get(`/api/orgs/${orgId}/setlists/${setlist.id}/slides`);
  assert.equal(slides.status, 200);
  noLeaks({ text: slides.text.replaceAll(M[1], '') }, 'the slides'); // the item keeps its song id, not its words
  const dto = await listener.get(`/api/orgs/${orgId}/setlists/${setlist.id}`);
  assert.equal(dto.json.items[1].missing, true);
  assert.equal(dto.json.items[1].title, '');
  assert.equal((await admin2.del('/api/admin/verify')).status, 200);
});

test('an admin outside admin mode sees what a listener sees, and may not change a status', async () => {
  const me = (await admin.get('/api/me')).json;
  assert.equal(me.is_admin, true);
  assert.equal(me.admin_mode_until, null);
  await seesNothingHeld(admin, 'admin');
  const r = await setStatus(admin, M[1], 'public_domain');
  assert.equal(r.status, 403);
  assert.equal(r.json.error.code, 'admin_unverified');
});

test('admin mode: the password again, refused when wrong or weak, audited, tied to one session', async () => {
  const wrong = await turnOn(admin, 'not my password at all');
  assert.equal(wrong.status, 403);
  assert.equal(wrong.json.error.code, 'wrong_password');
  assert.equal((await admin.get('/api/me')).json.admin_mode_until, null);
  assert.ok(await store.get("SELECT 1 AS x FROM audit_log WHERE action = 'admin.verify_failed' AND user_id = ?", [adminId]));
  assert.equal((await turnOn(admin, 42)).status, 403);

  // An admin whose password is too short to be an admin's: no admin mode until it changes.
  const weak = await turnOn(weakAdmin, WEAK_ADMIN_PASSWORD);
  assert.equal(weak.status, 403);
  assert.equal(weak.json.error.code, 'weak_admin_password');
  assert.equal((await weakAdmin.get('/api/me')).json.admin_mode_until, null);
  assert.equal((await weakAdmin.get('/api/hymnals/test-pending')).status, 404);
  // ...and a new admin password must be long enough.
  const short = await weakAdmin.post('/api/me/password', { password: WEAK_ADMIN_PASSWORD, new_password: 'fourteen chars' }); // one short of ADMIN_MIN_LENGTH
  assert.equal(short.status, 400);
  assert.equal(short.json.error.code, 'weak_admin_password');

  const before = Date.now();
  const on = await turnOn(admin);
  assert.equal(on.status, 200);
  assert.ok(on.json.admin_mode_until >= before + ADMIN_MODE_MS && on.json.admin_mode_until <= Date.now() + ADMIN_MODE_MS);
  assert.equal((await admin.get('/api/me')).json.admin_mode_until, on.json.admin_mode_until);
  assert.ok(await store.get("SELECT 1 AS x FROM audit_log WHERE action = 'admin.verify' AND user_id = ?", [adminId]));

  // Another sign-in of the same admin is not in admin mode.
  const other = await login(srv.base, 'pend-admin', ADMIN_PASSWORD);
  assert.equal((await other.get('/api/me')).json.admin_mode_until, null);
  assert.equal((await other.get('/api/hymnals/test-pending')).status, 404);
  await other.post('/api/auth/logout');

  // Password tries are limited per account (5 a minute), right ones included, so guessing is slow.
  await forgetTries(adminId);
  for (let i = 0; i < 5; i++) assert.equal((await admin.post('/api/admin/verify', { password: `guess ${i}` })).status, 403);
  const limited = await admin.post('/api/admin/verify', { password: ADMIN_PASSWORD });
  assert.deepEqual([limited.status, limited.json.error.code], [429, 'rate_limited']);
});

test('in admin mode: the held hymns in the hymnbook, marked, with their credits and no way to play them', async () => {
  assert.equal((await turnOn(admin)).status, 200);
  const shelf = (await admin.get('/api/hymnals')).json;
  const pending = shelf.find((x) => x.id === 'test-pending');
  assert.deepEqual([pending.entries, pending.pending, pending.public], [3, 3, false]);
  const mixed = shelf.find((x) => x.id === 'test-mixed');
  assert.deepEqual([mixed.entries, mixed.pending, mixed.public], [3, 1, true]);

  const index = (await admin.get('/api/hymnals/test-mixed')).json;
  assert.deepEqual(index.entries.map((e) => [e.number, e.status]), [[1, 'public_domain'], [2, 'pending_permission'], [3, 'public_domain']]);

  const one = await admin.get('/api/hymnals/test-pending/hymns/1');
  assert.equal(one.status, 200);
  assert.ok(one.text.includes(MARK.p1));
  assert.equal(one.json.admin_only, true);
  assert.deepEqual(one.json.sources, []);
  assert.equal(one.json.next, 2);
  assert.deepEqual(
    [one.json.attribution.hymnal_source, one.json.attribution.hymn_number, one.json.attribution.category, one.json.attribution.lyricist, one.json.attribution.copyright_status],
    ['Test Pending Hymnal', '1', 'bhajan', 'परीक्षण लेखक', 'pending_permission']);
  const two = (await admin.get('/api/hymnals/test-pending/hymns/2')).json;
  assert.deepEqual([two.attribution.category, two.attribution.translator], ['korus', 'परीक्षण अनुवादक']);
  const three = (await admin.get('/api/hymnals/test-pending/hymns/3')).json;
  assert.deepEqual([three.attribution.category, three.attribution.scripture_reference], ['scripture', 'मत्ती ६:९–१३']);
  const held = await admin.get('/api/hymnals/test-mixed/hymns/2');
  assert.equal(held.json.admin_only, true);
  assert.deepEqual(held.json.sources, [], 'its recording is not offered');
  assert.equal((await admin.get('/api/hymnals/test-mixed/hymns/1')).json.next, 2);
  assert.equal((await admin.get('/api/hymnals/test-mixed/hymns/1')).json.admin_only, undefined);

  // Admin mode opens the hymnbook only: songs, recordings, search and churches stay as they were.
  for (const id of HELD) assert.equal((await admin.get(`/api/songs/${id}`)).status, 404);
  assert.equal((await admin.get('/api/sources/src-held')).status, 404);
  for (const q of [MARK.p1, MARK.m2, 'Quorvex']) noLeaks(await admin.get(`/api/search?q=${q}`), `admin-mode search "${q}"`);

  // Ending it, and its hour running out, close them again.
  assert.equal((await admin.del('/api/admin/verify')).status, 200);
  assert.equal((await admin.get('/api/hymnals/test-pending/hymns/1')).status, 404);
  assert.equal((await turnOn(admin)).status, 200);
  await store.run('UPDATE sessions SET admin_verified_at = ? WHERE user_id = ?', [Date.now() - ADMIN_MODE_MS - 1000, adminId]);
  assert.equal((await admin.get('/api/hymnals/test-pending/hymns/1')).status, 404);
  assert.equal((await admin.get('/api/me')).json.admin_mode_until, null);
  await store.run('UPDATE sessions SET admin_verified_at = ? WHERE user_id = ?', [Date.now() + 10 * ADMIN_MODE_MS, adminId]);
  assert.equal((await admin.get('/api/hymnals/test-pending/hymns/1')).status, 404, 'a time in the future is not admin mode');
  await store.run('UPDATE sessions SET admin_verified_at = NULL WHERE user_id = ?', [adminId]);
});

test('admin mode is for a catalog admin only, and ends with the session', () => {
  const now = 1_000_000_000;
  const adminIds = new Set(['7']); // as parseAdminIds() makes it
  assert.equal(adminModeUntil({ id: 7, adminVerifiedAt: now - 10 }, adminIds, now), now - 10 + ADMIN_MODE_MS);
  assert.equal(adminModeUntil({ id: 8, adminVerifiedAt: now - 10 }, adminIds, now), null, 'not an admin');
  assert.equal(adminModeUntil({ id: 7, adminVerifiedAt: null }, adminIds, now), null);
  assert.equal(adminModeUntil({ id: 7, adminVerifiedAt: now - ADMIN_MODE_MS }, adminIds, now), null, 'an hour on');
  assert.equal(inAdminMode({ id: 7, adminVerifiedAt: now + 1 }, adminIds, now), false, 'from the future');
  assert.equal(inAdminMode(null, adminIds, now), false);
  // Without admin mode the condition always holds back pending_permission.
  assert.match(cleared('s'), /pending_permission/);
  assert.equal(cleared('s', { admin: true }), '1 = 1');
});

test('changing a status: admin mode only, a known status, a catalog hymn in a catalog hymnal, same-origin, audited', async () => {
  assert.equal((await turnOn(admin)).status, 200);
  // Bad input.
  for (const status of ['bogus', '', null, 7, 'PUBLIC_DOMAIN', "public_domain' OR 1=1 --"]) {
    const r = await setStatus(admin, M[1], status);
    assert.equal(r.status, 400, `status ${JSON.stringify(status)}`);
  }
  // Not a hymn this route may change: unknown, malformed, a catalog song in no hymnal, a church's own song.
  const plain = (await store.get('SELECT id FROM songs WHERE org_id IS NULL AND id NOT IN (SELECT song_id FROM hymnal_entries) ORDER BY id LIMIT 1')).id;
  await importHymnal(store, { id: 'test-church-book', name: 'A church’s own hymnal', language: 'ne', permission: 'Test fixture only.', credit: CREDIT,
    hymns: [{ number: 1, title: 'चर्चको परीक्षण भजन', copyright_status: 'public_domain', lyrics: 'पद १\nचर्चको हरफ\nअर्को हरफ' }] }, { orgId, now: 1 });
  const churchSong = hymnSongId('test-church-book', 1);
  assert.equal((await store.get('SELECT org_id FROM songs WHERE id = ?', [churchSong])).org_id, orgId);
  for (const id of ['nope', '..%2F..%2Fetc', 'x'.repeat(65), "a' OR '1'='1", plain, churchSong]) {
    const r = await setStatus(admin, id, 'public_domain');
    assert.equal(r.status, 404, `id ${id}: ${r.text}`);
  }
  assert.equal((await store.get('SELECT copyright_status FROM songs WHERE id = ?', [churchSong])).copyright_status, 'public_domain', 'imported as public_domain, unchanged');
  // Another site can't make the change (CSRF): Sec-Fetch-Site, or an Origin that isn't ours.
  assert.equal((await setStatus(admin, M[1], 'public_domain', { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await setStatus(admin, M[1], 'public_domain', { Origin: 'https://evil.example' })).status, 403);
  const form = await fetch(`${srv.base}/api/admin/songs/${M[1]}/copyright-status`, { method: 'PUT', headers: { Cookie: admin.cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'status=public_domain' });
  assert.equal(form.status, 415);
  assert.equal((await store.get('SELECT copyright_status FROM songs WHERE id = ?', [M[1]])).copyright_status, 'pending_permission');

  // Cleared: the hymn is public in its hymnal (which has a permission note).
  const ok = await setStatus(admin, M[1], 'licensed');
  assert.equal(ok.status, 200);
  assert.deepEqual([ok.json.copyright_status, ok.json.pending, ok.json.public], ['licensed', false, true]);
  const audit = await store.get("SELECT details FROM audit_log WHERE action = 'song.copyright_status' AND target_id = ? ORDER BY created_at DESC LIMIT 1", [M[1]]);
  assert.deepEqual(JSON.parse(audit.details), { from: 'pending_permission', to: 'licensed' });
  assert.equal((await listener.get('/api/hymnals/test-mixed/hymns/2')).status, 200);
  assert.ok((await listener.get(`/api/search?q=${MARK.m2}`)).text.includes(M[1]), 'and found by its words');
  // Back to pending: hidden again.
  assert.equal((await setStatus(admin, M[1], 'pending_permission')).json.pending, true);
  assert.equal((await listener.get('/api/hymnals/test-mixed/hymns/2')).status, 404);

  // A hymn of a hymnal with no permission note stays hidden even when cleared.
  const lone = await setStatus(admin, P[0], 'public_domain');
  assert.deepEqual([lone.json.public, lone.json.pending], [false, false]);
  assert.equal((await listener.get('/api/hymnals/test-pending')).status, 404);
  assert.equal((await listener.get(`/api/songs/${P[0]}`)).status, 404);
  assert.equal((await setStatus(admin, P[0], 'pending_permission')).status, 200);

  // Outside admin mode again: refused.
  await admin.del('/api/admin/verify');
  assert.equal((await setStatus(admin, M[1], 'public_domain')).json.error.code, 'admin_unverified');
});

test('the importer: no permission note only when every hymn is pending; --keep-status keeps what admins cleared', async () => {
  assert.deepEqual(checkHymnal(pendingFile()).problems, []);
  const mixedNoNote = mixedFile();
  delete mixedNoNote.permission;
  assert.match(checkHymnal(mixedNoNote).problems.join('\n'), /permission/);
  const oneOpen = pendingFile();
  oneOpen.hymns[2].copyright_status = 'public_domain';
  assert.match(checkHymnal(oneOpen).problems.join('\n'), /permission/);
  assert.match(checkHymnal({ ...pendingFile(), copyright_status: 'unknown' }).problems.join('\n'), /copyright_status/);

  await store.run("UPDATE songs SET copyright_status = 'licensed' WHERE id = ?", [P[1]]);
  const kept = await importHymnal(store, pendingFile(), { now: 2, keepStatus: true });
  assert.deepEqual([kept.updated, kept.pending], [3, 2]);
  assert.equal((await store.get('SELECT copyright_status FROM songs WHERE id = ?', [P[1]])).copyright_status, 'licensed');
  const reset = await importHymnal(store, pendingFile(), { now: 3 });
  assert.equal(reset.pending, 3);
  assert.equal((await store.get('SELECT copyright_status FROM songs WHERE id = ?', [P[1]])).copyright_status, 'pending_permission');
  const audit = await store.get("SELECT details FROM audit_log WHERE action = 'hymnal.import' AND target_id = 'test-pending' ORDER BY created_at DESC LIMIT 1");
  assert.equal(JSON.parse(audit.details).pending, 3);
});

test('making a hymnbook public: admin mode only, a catalog hymnbook, a permission note, confirmed, same-origin, audited; and hiding it again', async () => {
  const url = '/api/admin/hymnals/test-pending/public';
  const body = { permission: 'Test fixture: permission given for these tests only.', credit: 'Test credit line for the published book', status: 'committee_attributed', confirm: true };
  const statuses = async () => (await store.all(`SELECT copyright_status AS s FROM songs WHERE id IN (${P.map(() => '?').join(', ')}) ORDER BY id`, P)).map((r) => r.s);
  // Nobody but an admin in admin mode.
  assert.equal((await anon.putJson(url, body)).status, 401);
  assert.equal((await anon.del(url)).status, 401);
  assert.equal((await listener.putJson(url, body)).json.error.code, 'not_admin');
  assert.equal((await listener.del(url)).status, 403);
  const off = await admin.putJson(url, body);
  assert.equal(off.status, 403);
  assert.equal(off.json.error.code, 'admin_unverified');
  assert.equal((await admin.del(url)).json.error.code, 'admin_unverified');
  assert.equal((await turnOn(admin)).status, 200);
  // Bad input: no note (or one too short or long), no credit, a status that keeps it hidden, not confirmed.
  const { confirm: _confirm, ...unconfirmed } = body;
  for (const bad of [{ ...body, permission: '' }, { ...body, permission: 'too short' }, { ...body, permission: 'x'.repeat(1001) }, { ...body, permission: 7 },
    { ...body, credit: '' }, { ...body, credit: 'x'.repeat(301) }, { ...body, status: 'pending_permission' }, { ...body, status: 'restricted' }, { ...body, status: 'bogus' },
    { ...body, confirm: false }, { ...body, confirm: 'true' }, unconfirmed]) {
    const r = await admin.putJson(url, bad);
    assert.equal(r.status, 400, `${JSON.stringify(bad).slice(0, 90)}: ${r.text}`);
  }
  // Not one of the catalog's hymnbooks: unknown, malformed, a church's own.
  for (const id of ['nope', 'x'.repeat(65), "a' OR '1'='1", 'test-church-book']) {
    assert.equal((await admin.putJson(`/api/admin/hymnals/${encodeURIComponent(id)}/public`, body)).status, 404, id);
    assert.equal((await admin.del(`/api/admin/hymnals/${encodeURIComponent(id)}/public`)).status, 404, id);
  }
  assert.equal((await store.get("SELECT permission_note FROM hymnals WHERE id = 'test-church-book'")).permission_note, 'Test fixture only.');
  // Another site can't do it (CSRF), nor a form post.
  assert.equal((await admin.putJsonWith(url, body, { 'Sec-Fetch-Site': 'cross-site' })).status, 403);
  assert.equal((await admin.putJsonWith(url, body, { Origin: 'https://evil.example' })).status, 403);
  const form = await fetch(srv.base + url, { method: 'PUT', headers: { Cookie: admin.cookie, 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'confirm=true' });
  assert.equal(form.status, 415);
  assert.equal((await listener.get('/api/hymnals/test-pending')).status, 404, 'still hidden');
  assert.deepEqual(await statuses(), ['pending_permission', 'pending_permission', 'pending_permission']);

  // Made public: the note and credit recorded, the held hymns cleared, audited.
  const ok = await admin.putJson(url, body);
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual([ok.json.public, ok.json.published, ok.json.hymns], [true, 3, 3]);
  const row = await store.get("SELECT permission_note, credit FROM hymnals WHERE id = 'test-pending'");
  assert.deepEqual([row.permission_note, row.credit], [body.permission, body.credit]);
  assert.deepEqual(await statuses(), ['committee_attributed', 'committee_attributed', 'committee_attributed']);
  const audit = await store.get("SELECT user_id, details FROM audit_log WHERE action = 'hymnal.publish' AND target_id = 'test-pending' ORDER BY created_at DESC LIMIT 1");
  assert.equal(audit.user_id, adminId);
  assert.deepEqual(JSON.parse(audit.details), { name: 'Test Pending Hymnal', status: 'committee_attributed', published: 3, was_public: false, credit_changed: true });
  // Every listener sees it now: the shelf, the index, a hymn with its credit, its song page, search, a church's picker. Still not without an account.
  assert.ok((await listener.get('/api/hymnals')).json.some((x) => x.id === 'test-pending' && x.entries === 3));
  assert.deepEqual((await listener.get('/api/hymnals/test-pending')).json.entries.map((e) => e.number), [1, 2, 3]);
  const one = await listener.get('/api/hymnals/test-pending/hymns/1');
  assert.equal(one.status, 200);
  assert.ok(one.text.includes(MARK.p1));
  assert.equal(one.json.attribution.copyright_status, 'committee_attributed');
  assert.equal(one.json.hymnal.credit.text, body.credit);
  assert.equal(one.json.admin_only, undefined);
  assert.equal((await listener.get(`/api/songs/${P[0]}`)).status, 200);
  assert.ok((await listener.get(`/api/search?q=${MARK.p1}`)).text.includes(P[0]));
  assert.ok((await listener.get(`/api/orgs/${orgId}/hymnals`)).json.some((x) => x.id === 'test-pending'));
  assert.equal((await anon.get('/api/hymnals/test-pending/hymns/1')).status, 401);
  assert.equal((await admin.get('/api/hymnals/test-pending')).json.public, true);

  // Re-importing the file with --keep-status leaves what the admin decided: note, credit and statuses.
  await importHymnal(store, pendingFile(), { now: 4, keepStatus: true });
  const kept = await store.get("SELECT permission_note, credit FROM hymnals WHERE id = 'test-pending'");
  assert.deepEqual([kept.permission_note, kept.credit], [body.permission, body.credit]);
  assert.equal((await listener.get('/api/hymnals/test-pending/hymns/1')).status, 200);

  // Hidden again (e.g. a takedown): gone for listeners everywhere, statuses kept, audited.
  const hide = await admin.del(url);
  assert.deepEqual([hide.status, hide.json.public], [200, false]);
  assert.equal((await store.get("SELECT permission_note FROM hymnals WHERE id = 'test-pending'")).permission_note, null);
  assert.ok(!(await listener.get('/api/hymnals')).json.some((x) => x.id === 'test-pending'));
  assert.equal((await listener.get('/api/hymnals/test-pending/hymns/1')).status, 404);
  assert.equal((await listener.get(`/api/songs/${P[0]}`)).status, 404);
  noLeaks(await listener.get(`/api/search?q=${MARK.p1}`), 'search once hidden');
  assert.deepEqual(await statuses(), ['committee_attributed', 'committee_attributed', 'committee_attributed']);
  assert.ok(await store.get("SELECT 1 AS x FROM audit_log WHERE action = 'hymnal.unpublish' AND target_id = 'test-pending'"));
  assert.equal((await admin.get('/api/hymnals/test-pending')).json.public, false, 'admin mode still reads it');

  // A takedown holds: re-importing a file that carries a permission note leaves it hidden,
  // unless publishing is asked for (the CLI's --permission). Audited either way.
  const noted = () => ({ ...pendingFile(), copyright_status: 'committee_attributed', permission: 'Old note from the file, before the takedown.' });
  const again = await importHymnal(store, noted(), { now: 6 });
  assert.deepEqual([again.heldHidden, again.wasPublic, again.isPublic], [true, false, false]);
  assert.equal((await store.get("SELECT permission_note FROM hymnals WHERE id = 'test-pending'")).permission_note, null);
  assert.equal((await listener.get('/api/hymnals/test-pending/hymns/1')).status, 404, 'still hidden after a re-import');
  noLeaks(await listener.get(`/api/search?q=${MARK.p1}`), 'search after a re-import');
  const held = JSON.parse((await store.get("SELECT details FROM audit_log WHERE action = 'hymnal.import' AND target_id = 'test-pending' ORDER BY created_at DESC LIMIT 1")).details);
  assert.deepEqual([held.held_hidden, held.permission], [true, false]);
  // A restricted hymn stays restricted on a plain re-import: only admin mode lifts that.
  await store.run("UPDATE songs SET copyright_status = 'restricted' WHERE id = ?", [P[2]]);
  const pub = await importHymnal(store, noted(), { now: 7, publish: true });
  assert.deepEqual([pub.heldHidden, pub.isPublic, pub.keptRestricted], [false, true, 1]);
  const made = JSON.parse((await store.get("SELECT details FROM audit_log WHERE action = 'hymnal.import' AND target_id = 'test-pending' ORDER BY created_at DESC LIMIT 1")).details);
  assert.deepEqual([made.was_public, made.is_public, made.permission], [false, true, true], 'the log says the import made it public');
  assert.equal((await store.get('SELECT copyright_status FROM songs WHERE id = ?', [P[2]])).copyright_status, 'restricted');
  assert.deepEqual((await statuses()).sort(), ['committee_attributed', 'committee_attributed', 'restricted']);
  assert.equal((await listener.get('/api/hymnals/test-pending/hymns/1')).status, 200, 'published on purpose');
  assert.equal((await listener.get('/api/hymnals/test-pending/hymns/3')).status, 404, 'the restricted one stays out');
  // A public book re-imported from a file without a note is hidden (the file says so), and says it was public.
  const plain = await importHymnal(store, pendingFile(), { now: 8 });
  assert.deepEqual([plain.wasPublic, plain.isPublic, plain.heldHidden], [true, false, false]);

  // Back as the other tests found it: every hymn pending, no note.
  await store.run("UPDATE songs SET copyright_status = 'pending_permission' WHERE id = ?", [P[2]]);
  await importHymnal(store, pendingFile(), { now: 5 });
  assert.deepEqual(await statuses(), ['pending_permission', 'pending_permission', 'pending_permission']);
  // A hidden book's held hymns stay held when a file with a note and cleared statuses comes
  // in without publishing: its note isn't applied, so neither are its clearances.
  const heldAgain = await importHymnal(store, noted(), { now: 9 });
  assert.deepEqual([heldAgain.heldHidden, heldAgain.isPublic, heldAgain.pending], [true, false, 3]);
  assert.deepEqual(await statuses(), ['pending_permission', 'pending_permission', 'pending_permission']);
  const heldLog = JSON.parse((await store.get("SELECT details FROM audit_log WHERE action = 'hymnal.import' AND target_id = 'test-pending' ORDER BY created_at DESC LIMIT 1")).details);
  assert.deepEqual([heldLog.held_hidden, heldLog.is_public, heldLog.pending], [true, false, 3]);
  await importHymnal(store, pendingFile(), { now: 10 });
  await admin.del('/api/admin/verify');
});

test('nothing static or cached holds them: the service worker never caches the API, and docs serve Markdown only', async () => {
  const sw = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(sw, /if \(url\.pathname\.startsWith\('\/api\/'\)\) return; \/\/ always live/);
  assert.match(sw, /'\/js\/admin-mode\.js'/);
  // No file the app serves holds hymn words: the hymnal and its PDF stay out of public/ and docs/.
  for (const url of ['/docs/Nepali%20Christiya%20Bhajan.pdf', '/docs/anything.pdf', '/private/ncb-bhajan.json', '/data/ainos.db', '/../private/x.json']) {
    assert.equal((await anon.get(url)).status, 404, url);
  }
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  for (const file of walk(fileURLToPath(new URL('../public/', import.meta.url)))) {
    const text = fs.readFileSync(file, 'latin1');
    assert.ok(!Object.values(MARK).some((m) => text.includes(m)), file);
    assert.ok(!/\.pdf$/i.test(file), `${file}: no PDFs in public/`);
  }
});

test('passwords: the policy on signup and change, per-account login lockout, unknown names, and older hashes upgraded', async () => {
  // Policy (NIST style): common passwords, the username, one repeated character; admins need ADMIN_MIN_LENGTH.
  assert.equal(passwordProblem('password123')?.code, 'common_password');
  assert.equal(passwordProblem('Hallelujah!!')?.code, 'common_password');
  assert.equal(passwordProblem('aaaaaaaaaaaa')?.code, 'common_password');
  assert.equal(passwordProblem('my name is ruthie ok', { username: 'Ruthie' })?.code, 'password_has_username');
  assert.equal(passwordProblem('x'.repeat(3) + 'a quiet morning', { username: 'ab' }), null, 'short names are not checked');
  assert.equal(passwordProblem('a quiet morning hymn', { admin: true }), null);
  assert.equal(passwordProblem('quiet morning', { admin: true })?.code, 'weak_admin_password');
  assert.equal(ADMIN_MIN_LENGTH, 15);
  const bad = await client(srv.base).post('/api/auth/signup', { username: 'pend-common', password: 'iloveyou1' });
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'common_password']);
  const named = await client(srv.base).post('/api/auth/signup', { username: 'pend-named', password: 'hello pend-named friend' });
  assert.deepEqual([named.status, named.json.error.code], [400, 'password_has_username']);
  const change = await listener.post('/api/me/password', { password: 'correct horse battery', new_password: 'password1' });
  assert.deepEqual([change.status, change.json.error.code], [400, 'common_password']);

  // Ten wrong passwords lock that account's sign-in for the window, from anywhere, any letter case.
  await signup(srv.base, 'pend-locked', 'a long and private phrase');
  for (let i = 0; i < 10; i++) {
    const r = await client(srv.base).post('/api/auth/login', { username: i % 2 ? 'PEND-LOCKED' : 'pend-locked', password: `wrong guess ${i}` });
    assert.deepEqual([r.status, r.json.error.code], [401, 'bad_credentials']);
  }
  const locked = await client(srv.base).post('/api/auth/login', { username: 'pend-locked', password: 'a long and private phrase' });
  assert.deepEqual([locked.status, locked.json.error.code], [429, 'rate_limited']);
  assert.equal((await login(srv.base, 'pend-listener', 'correct horse battery').then(() => 200)), 200, 'other accounts are not affected');
  // A good password doesn't count against the limit.
  for (let i = 0; i < 12; i++) await login(srv.base, 'pend-listener', 'correct horse battery');

  // An unknown name gets the same answer as a wrong password, after the same work.
  const unknown = await client(srv.base).post('/api/auth/login', { username: 'nobody-here-at-all', password: 'whatever it is' });
  assert.deepEqual([unknown.status, unknown.json.error.code], [401, 'bad_credentials']);
  assert.equal(await verifyNothing('anything'), false);
  for (const odd of [{ username: ['x'], password: 'y' }, { username: 'x', password: { a: 1 } }, { username: 'x'.repeat(65), password: 'y' }, { username: 'pend-listener', password: 'x'.repeat(201) }]) {
    assert.equal((await client(srv.base).post('/api/auth/login', odd)).status, 401);
  }

  // A hash from before (scrypt N=2^14, r=8, p=1) still signs in, and is replaced at today's cost.
  await signup(srv.base, 'pend-oldhash', 'an older stored phrase');
  const salt = crypto.randomBytes(16);
  const legacy = `scrypt$16384$${salt.toString('base64')}$${crypto.scryptSync('an older stored phrase', salt, 32, { N: 16384, r: 8, p: 1 }).toString('base64')}`;
  await store.run("UPDATE users SET password_hash = ? WHERE username = 'pend-oldhash'", [legacy]);
  assert.equal(needsRehash(legacy), true);
  assert.equal(await verifyPassword('an older stored phrase', legacy), true);
  await login(srv.base, 'pend-oldhash', 'an older stored phrase');
  const upgraded = (await store.get("SELECT password_hash FROM users WHERE username = 'pend-oldhash'")).password_hash;
  assert.match(upgraded, /^scrypt\$N=32768,r=8,p=3\$/);
  assert.equal(needsRehash(upgraded), false);
  await login(srv.base, 'pend-oldhash', 'an older stored phrase');

  // A stored hash can't ask for more work than allowed, or be something else entirely.
  const current = await hashPassword('x y z w q');
  assert.match(current, /^scrypt\$N=32768,r=8,p=3\$/);
  for (const bogus of [current.replace('N=32768', 'N=4194304'), current.replace('N=32768', 'N=30000'), current.replace('p=3', 'p=99'), current.replace('r=8', 'r=4096'), 'plaintext', 'scrypt$x$y$z', '']) {
    assert.equal(await verifyPassword('x y z w q', bogus), false, bogus.slice(0, 30));
  }
});
