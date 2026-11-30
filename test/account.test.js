// Account and privacy (spec 5.5, S20): display name, password change, log out
// everywhere, and deleting an account with everything that is the person's.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, signup, login, client, sse } from './helpers.js';
import { HYMN_IDS } from '../scripts/generate.js';

const PASSWORD = 'correct horse battery';
let srv;
before(async () => { srv = await startTestServer(); });
after(async () => { await srv?.close(); });
const db = () => srv.app.store;
const userId = async (username) => Number((await db().get('SELECT id FROM users WHERE username = ?', [username])).id);
const count = async (sql, args) => Number((await db().get(sql, args)).n);

test('account routes need a session, and the shared demos can’t use them', async () => {
  const nobody = client(srv.base);
  const calls = [['patch', '/api/me', { display_name: 'x' }], ['post', '/api/me/password', {}], ['post', '/api/sessions/revoke-all', {}], ['delJson', '/api/me', {}]];
  for (const [method, url, body] of calls) assert.equal((await nobody[method](url, body)).status, 401, `${method} ${url}`);
  for (const path of ['/api/auth/demo', '/api/auth/church-demo']) {
    const demo = client(srv.base);
    assert.equal((await demo.post(path, { language: 'en' })).status, 200);
    for (const [method, url, body] of calls) {
      const r = await demo[method](url, body);
      assert.equal(r.status, 403, `${path}: ${method} ${url} → ${r.text}`);
      assert.equal(r.json.error.code, 'demo_not_allowed');
    }
    assert.equal((await demo.get('/api/me')).status, 200, 'still signed in');
  }
});

test('a display name can be changed, within limits', async () => {
  const c = await signup(srv.base, 'rename-me');
  assert.equal((await c.patch('/api/me', { display_name: '  Asha   Rai ' })).json.display_name, 'Asha Rai');
  assert.equal((await c.get('/api/me')).json.display_name, 'Asha Rai');
  for (const bad of ['', '   ', 'x'.repeat(41), 7, null]) assert.equal((await c.patch('/api/me', { display_name: bad })).status, 400, String(bad));
  assert.equal((await c.get('/api/me')).json.display_name, 'Asha Rai');
});

test('a new password needs the old one, signs other devices out, and keeps this one in', async () => {
  const here = await signup(srv.base, 'pw-change');
  const elsewhere = await login(srv.base, 'pw-change', PASSWORD);
  const stream = sse(srv.base, '/api/connect/dealer?device_id=device-pw-1&name=Phone&type=computer', elsewhere.cookie);
  await stream.next('hello');

  const wrong = await here.post('/api/me/password', { password: 'not my password', new_password: 'another good one' });
  assert.equal(wrong.status, 403, 'not 401: the app treats 401 as signed out');
  assert.equal(wrong.json.error.code, 'wrong_password');
  for (const short of ['short', '', 12345678, undefined]) {
    const r = await here.post('/api/me/password', { password: PASSWORD, new_password: short });
    assert.equal(r.json.error.code, 'bad_password');
  }
  assert.equal((await elsewhere.get('/api/me')).status, 200, 'nothing changed yet');

  const old = here.cookie;
  const ok = await here.post('/api/me/password', { password: PASSWORD, new_password: 'another good one' });
  assert.equal(ok.status, 200, ok.text);
  assert.notEqual(here.cookie, old, 'a new session');
  assert.equal((await here.get('/api/me')).status, 200);
  assert.equal((await elsewhere.get('/api/me')).status, 401);
  assert.equal((await fetch(`${srv.base}/api/me`, { headers: { Cookie: old } })).status, 401, 'the old session is gone too');
  assert.equal(srv.app.hub.devices(await userId('pw-change')).length, 0, 'its playback stream is closed');
  stream.close();
  assert.equal((await client(srv.base).post('/api/auth/login', { username: 'pw-change', password: PASSWORD })).status, 401);
  await login(srv.base, 'pw-change', 'another good one');
});

test('guessing a password with a stolen session is rate-limited', async () => {
  const c = await signup(srv.base, 'pw-guess');
  const codes = [];
  for (let i = 0; i < 7; i++) codes.push((await c.delJson('/api/me', { password: `guess ${i}` })).status);
  assert.deepEqual(codes, [403, 403, 403, 403, 403, 429, 429]);
  const limited = await c.post('/api/me/password', { password: PASSWORD, new_password: 'another good one' });
  assert.equal(limited.status, 429, 'one limit for every route that asks');
  assert.ok(Number(limited.headers.get('retry-after')) > 0);
});

test('log out everywhere ends every session and every stream of that user only', async () => {
  const a = await signup(srv.base, 'everywhere');
  const b = await login(srv.base, 'everywhere', PASSWORD);
  const other = await signup(srv.base, 'somebody-else');
  const stream = sse(srv.base, '/api/connect/dealer?device_id=device-all-1&name=Tablet&type=tablet', b.cookie);
  await stream.next('hello');
  const held = a.cookie;
  const r = await a.post('/api/sessions/revoke-all');
  assert.deepEqual(r.json, { ok: true, sessions: 2 });
  assert.match(r.headers.get('set-cookie'), /Max-Age=0/);
  for (const cookie of [held, b.cookie]) assert.equal((await fetch(`${srv.base}/api/me`, { headers: { Cookie: cookie } })).status, 401);
  assert.equal(srv.app.hub.devices(await userId('everywhere')).length, 0);
  stream.close();
  assert.equal((await other.get('/api/me')).status, 200, 'nobody else');
  await login(srv.base, 'everywhere', PASSWORD);
});

test('deleting an account takes what is the person’s and leaves what is the church’s, unnamed', async () => {
  const admin = await signup(srv.base, 'stays-admin');
  const org = (await admin.post('/api/orgs', { name: 'Staying Church' })).json.id;
  const leaver = await signup(srv.base, 'leaver');
  const id = await userId('leaver');
  await db().run("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, 'leader', 1)", [org, id]);
  const setlist = (await leaver.post(`/api/orgs/${org}/setlists`, { name: 'Easter' })).json.id;
  const song = (await leaver.post(`/api/orgs/${org}/songs`, { title: 'Our own song', text: 'A line of it' })).json.id;
  const track = (await leaver.get('/api/home')).json.popular[0];
  await leaver.put(`/api/me/liked/${track.id}`);
  await leaver.put(`/api/me/following/${track.artist.id}`);
  const list = (await leaver.post('/api/playlists', { name: 'Leaverlist', is_public: true, track_ids: [track.id] })).json.id;
  const t0 = Date.now() - 60_000;
  await leaver.post('/api/events', { device_id: 'device-leaver', events: [
    { type: 'play_start', track_id: track.id, client_ts: t0 },
    { type: 'play_end', track_id: track.id, ms_played: 40_000, reason: 'trackdone', client_ts: t0 + 40_000 },
  ] });
  const source = (await db().get('SELECT id FROM song_sources WHERE song_id = ?', [HYMN_IDS.song('amazing-grace')])).id;
  await db().run("INSERT INTO lyric_timings (id, source_id, language, offset_ms, timings, created_by, org_id, updated_at) VALUES ('t-own', ?, 'en', 0, '[]', ?, NULL, 1), ('t-org', ?, 'en', 0, '[]', ?, ?, 1)", [source, id, source, id, org]);
  assert.ok(await count('SELECT COUNT(*) AS n FROM streams WHERE user_id = ?', [id]) > 0, 'there is something to delete');
  assert.ok((await admin.get('/api/search?q=leaverlist')).json.playlists.length);
  // The church admin changes the leaver's role, so the log also names them as a target.
  await admin.patch(`/api/orgs/${org}/members/${id}`, { role: 'operator' });

  assert.equal((await leaver.delJson('/api/me', {})).status, 403, 'no password, no deletion');
  assert.ok(await count('SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE ?', [`user:${id}:%`]) > 0);
  const held = leaver.cookie;
  const gone = await leaver.delJson('/api/me', { password: PASSWORD });
  assert.equal(gone.status, 200, gone.text);
  assert.match(gone.headers.get('set-cookie'), /Max-Age=0/);
  assert.equal((await fetch(`${srv.base}/api/me`, { headers: { Cookie: held } })).status, 401);
  assert.equal((await client(srv.base).post('/api/auth/login', { username: 'leaver', password: PASSWORD })).status, 401);

  for (const table of ['sessions', 'liked_tracks', 'followed_artists', 'streams', 'events', 'generated_playlists', 'user_settings', 'org_members', 'audit_log']) {
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`, [id]), 0, table);
  }
  assert.equal(await count('SELECT COUNT(*) AS n FROM users WHERE id = ?', [id]), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM rate_limits WHERE key LIKE ?', [`%user:${id}:%`]), 0, 'its limits');
  assert.equal(await count('SELECT COUNT(*) AS n FROM playlists WHERE id = ?', [list]), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM playlist_tracks WHERE playlist_id = ?', [list]), 0);
  assert.equal((await admin.get('/api/search?q=leaverlist')).json.playlists.length, 0, 'their public playlist leaves search');
  const timings = await db().all("SELECT id, created_by FROM lyric_timings WHERE id IN ('t-own', 't-org')");
  assert.deepEqual(timings.map((x) => [x.id, x.created_by]), [['t-org', null]]);
  for (const table of ['songs', 'lyric_timings', 'org_invites', 'setlists', 'hymnals', 'orgs']) {
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE created_by = ?`, [id]), 0, `${table}.created_by`);
  }
  assert.equal(await count("SELECT COUNT(*) AS n FROM audit_log WHERE target_type = 'user' AND target_id = ?", [String(id)]), 0);

  // The church keeps its setlist, song and log.
  assert.equal((await admin.get(`/api/orgs/${org}/setlists/${setlist}`)).json.name, 'Easter');
  assert.ok((await admin.get(`/api/orgs/${org}/songs`)).json.some((s) => s.id === song));
  assert.deepEqual((await admin.get(`/api/orgs/${org}/members`)).json.map((m) => m.display_name), ['stays-admin']);
  const log = await db().all('SELECT action, user_id FROM audit_log WHERE org_id = ?', [org]);
  assert.ok(log.some((x) => x.action === 'setlist.create' && x.user_id === null));
  assert.ok(log.some((x) => x.action === 'member.account_deleted' && x.user_id === null));

  // The name is free again, and a new account with it starts empty.
  const again = await signup(srv.base, 'leaver');
  assert.deepEqual((await again.get('/api/me/orgs')).json, []);
  assert.equal((await again.get('/api/me/liked')).json.tracks.length, 0);
});

test('a church’s only admin can’t delete their account, and nothing is half-deleted', async () => {
  const a = await signup(srv.base, 'only-admin');
  const id = await userId('only-admin');
  const org = (await a.post('/api/orgs', { name: 'One Admin Church' })).json.id;
  const free = (await a.post('/api/orgs', { name: 'Two Admins Church' })).json.id;
  await signup(srv.base, 'second-admin');
  const second = await userId('second-admin');
  await db().run("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, 'admin', 1), (?, ?, 'member', 1)", [free, second, org, second]);
  const r = await a.delJson('/api/me', { password: PASSWORD });
  assert.equal(r.status, 409, r.text);
  assert.equal(r.json.error.code, 'last_admin');
  assert.match(r.json.error.message, /One Admin Church/, 'which church');
  assert.equal(await count('SELECT COUNT(*) AS n FROM org_members WHERE user_id = ?', [id]), 2, 'both memberships still there');
  assert.equal((await a.get('/api/me')).status, 200);
  // With another admin it works.
  assert.equal((await a.patch(`/api/orgs/${org}/members/${second}`, { role: 'admin' })).status, 200);
  assert.equal((await a.delJson('/api/me', { password: PASSWORD })).status, 200);
  assert.equal(await count("SELECT COUNT(*) AS n FROM org_members WHERE org_id = ? AND role = 'admin'", [org]), 1);
});

test('a catalog admin’s account can’t be deleted while it is on the list', async () => {
  let next = null;
  // The id the next sign-up gets, put on the list before the server starts.
  const s2 = await startTestServer({ prepare: async (dataDir) => {
    const { DatabaseSync } = await import('node:sqlite');
    const raw = new DatabaseSync(`${dataDir}/ainos.db`);
    next = Number(raw.prepare('SELECT MAX(id) AS m FROM users').get().m) + 1;
    raw.close();
    return { adminUserIds: String(next) };
  } });
  try {
    const c = await signup(s2.base, 'cat-admin');
    assert.equal((await c.get('/api/me')).json.is_admin, true);
    const r = await c.delJson('/api/me', { password: PASSWORD });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'catalog_admin');
    assert.equal((await c.get('/api/me')).json.id, next);
  } finally {
    await s2.close();
  }
});

test('an account that is gone neither joins nor makes a church, and is deleted once', async () => {
  const { deleteAccount } = await import('../server/account-routes.js');
  const { lockUser } = await import('../server/orgs.js');
  await signup(srv.base, 'gone-twice');
  const id = await userId('gone-twice');
  await db().tx((t) => deleteAccount(t, id));
  await assert.rejects(db().tx((t) => deleteAccount(t, id)), { status: 401 });
  await assert.rejects(db().tx((t) => lockUser(t, id)), { status: 401 });
});

test('of two password changes over the same old password, one wins', async () => {
  const c = await signup(srv.base, 'pw-race');
  const two = await login(srv.base, 'pw-race', PASSWORD);
  const results = await Promise.all([c, two].map((x, i) => x.post('/api/me/password', { password: PASSWORD, new_password: `a new password ${i}` })));
  const won = results.filter((r) => r.status === 200);
  assert.equal(won.length, 1, results.map((r) => r.status).join());
  assert.equal(await count('SELECT COUNT(*) AS n FROM sessions WHERE user_id = ?', [await userId('pw-race')]), 1);
});
