// Church settings (spec 5.6): rename and main language, deleting a church with
// everything it owns, and the admins' activity log.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, signup, client } from './helpers.js';
import { HYMN_IDS } from '../scripts/generate.js';
import { DEMO_ORG_ID } from '../server/demo.js';
import { activityText } from '../public/js/activity.js';

let srv, admin, leader, member, outsider, org;
const db = () => srv.app.store;
const count = async (sql, args) => Number((await db().get(sql, args)).n);
const userId = async (name) => Number((await db().get('SELECT id FROM users WHERE username = ?', [name])).id);
async function addMember(orgId, username, role) {
  await db().run('INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, ?, 1)', [orgId, await userId(username), role]);
}
before(async () => {
  srv = await startTestServer();
  admin = await signup(srv.base, 'ca-admin');
  leader = await signup(srv.base, 'ca-leader');
  member = await signup(srv.base, 'ca-member');
  outsider = await signup(srv.base, 'ca-outsider');
  org = (await admin.post('/api/orgs', { name: 'Riverside', language: 'en' })).json.id;
  await addMember(org, 'ca-leader', 'leader');
  await addMember(org, 'ca-member', 'member');
});
after(async () => { await srv?.close(); });

test('an admin renames the church and changes its main language; the values are checked', async () => {
  const r = await admin.patch(`/api/orgs/${org}`, { name: 'Riverside Church', default_language: 'ne' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.name, r.json.default_language], ['Riverside Church', 'ne']);
  const logged = () => count("SELECT COUNT(*) AS n FROM audit_log WHERE org_id = ? AND action IN ('org.rename', 'org.language')", [org]);
  assert.equal(await logged(), 2);
  assert.equal((await admin.patch(`/api/orgs/${org}`, { name: 'Riverside Church', default_language: 'ne' })).status, 200);
  assert.equal(await logged(), 2, 'saving what is already there is no change');
  for (const bad of [{ default_language: 'hi' }, { default_language: '' }, { default_language: null }, { name: '' }, {}]) {
    assert.equal((await admin.patch(`/api/orgs/${org}`, bad)).status, 400, JSON.stringify(bad));
  }
  for (const c of [leader, member]) assert.equal((await c.patch(`/api/orgs/${org}`, { default_language: 'en' })).status, 403);
  assert.equal((await outsider.patch(`/api/orgs/${org}`, { default_language: 'en' })).status, 404);
  assert.equal((await admin.get(`/api/orgs/${org}`)).json.default_language, 'ne');
});

test('the activity log is for admins, newest first, a page at a time', async () => {
  for (const c of [leader, member]) assert.equal((await c.get(`/api/orgs/${org}/audit`)).status, 403);
  assert.equal((await outsider.get(`/api/orgs/${org}/audit`)).status, 404);
  assert.equal((await client(srv.base).get(`/api/orgs/${org}/audit`)).status, 401);
  assert.deepEqual((await admin.get(`/api/orgs/${org}`)).json.permissions.filter((p) => /audit|delete/.test(p)).sort(), ['org.audit', 'org.delete']);
  assert.ok(!(await leader.get(`/api/orgs/${org}`)).json.permissions.includes('org.audit'));

  await leader.post(`/api/orgs/${org}/setlists`, { name: 'Palm Sunday' });
  await admin.patch(`/api/orgs/${org}/members/${await userId('ca-member')}`, { role: 'operator' });
  const log = (await admin.get(`/api/orgs/${org}/audit`)).json;
  assert.equal(log.next, null);
  assert.deepEqual(log.entries.map((x) => x.action).slice(0, 2), ['member.role', 'setlist.create']);
  const [role, setlist] = log.entries;
  assert.deepEqual([role.who, role.is_me, role.about, role.details], ['ca-admin', true, 'ca-member', { before: 'member', after: 'operator' }]);
  assert.deepEqual([setlist.who, setlist.is_me, setlist.details.name], ['ca-leader', false, 'Palm Sunday']);
  for (const x of log.entries) assert.deepEqual(Object.keys(x).sort(), ['about', 'action', 'at', 'details', 'id', 'is_me', 'who'], 'no user ids');

  // Every page, two at a time, is the whole log once each.
  const seen = [];
  for (let next = null, i = 0; i < 20; i++) {
    const page = (await admin.get(`/api/orgs/${org}/audit?limit=2${next ? `&before=${next}` : ''}`)).json;
    assert.ok(page.entries.length <= 2);
    seen.push(...page.entries.map((x) => x.id));
    next = page.next;
    if (!next) break;
  }
  assert.deepEqual(seen, log.entries.map((x) => x.id));
  for (const bad of ['limit=0', 'limit=101', 'limit=x', 'before=nonsense', 'before=1']) assert.equal((await admin.get(`/api/orgs/${org}/audit?${bad}`)).status, 400, bad);
});

test('the log shows one church only, and every entry reads as a sentence', async () => {
  const other = (await outsider.post('/api/orgs', { name: 'Elsewhere' })).json.id;
  const log = (await outsider.get(`/api/orgs/${other}/audit`)).json.entries;
  assert.deepEqual(log.map((x) => x.action), ['org.create']);
  assert.equal(activityText(log[0]), 'You created the church');
  const ours = (await admin.get(`/api/orgs/${org}/audit`)).json.entries;
  assert.ok(ours.some((x) => activityText(x) === 'You changed a role (ca-member): Member to Operator'));
  assert.ok(ours.some((x) => activityText(x) === 'ca-leader made the setlist “Palm Sunday”'));
  assert.ok(ours.some((x) => activityText(x) === 'You renamed the church from “Riverside” to “Riverside Church”'));
  for (const x of ours) assert.doesNotMatch(activityText(x), /\{\w+\}|chLog_/, x.action);
  // Every action the server writes has its own sentence.
  const fs = await import('node:fs');
  const dir = new URL('../server/', import.meta.url);
  const actions = new Set();
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(new URL(f, dir), 'utf8');
    for (const m of src.matchAll(/orgId[^\n]{0,80}action: (?:self \? )?'([a-z_.]+)'(?: : '([a-z_.]+)')?/g)) for (const a of [m[1], m[2]]) if (a) actions.add(a);
  }
  assert.ok(actions.size >= 14, `found ${[...actions].join(', ')}`);
  for (const action of actions) assert.notEqual(activityText({ action, who: 'W', details: {} }), `W: ${action}`, `${action} needs a chLog_ string`);
});

test('deleting a church needs an admin and its exact name, and takes everything it owns', async () => {
  const id = (await admin.post('/api/orgs', { name: 'Short Lived' })).json.id;
  await addMember(id, 'ca-leader', 'leader');
  const song = (await leader.post(`/api/orgs/${id}/songs`, { title: 'Shortlived song', text: 'One line' })).json.id;
  const hymn = HYMN_IDS.song('amazing-grace');
  assert.equal((await leader.putJson(`/api/orgs/${id}/songs/${hymn}/lyrics`, { text: 'Verse 1\nOur words' })).status, 200);
  const setlist = (await leader.post(`/api/orgs/${id}/setlists`, { name: 'S' })).json.id;
  await leader.putJson(`/api/orgs/${id}/setlists/${setlist}/items`, { items: [{ kind: 'song', song_id: song }, { kind: 'song', song_id: hymn }, { kind: 'blank' }] });
  const invite = (await admin.post(`/api/orgs/${id}/invites`, { role: 'member' })).json.token;
  const source = (await db().get('SELECT id FROM song_sources WHERE song_id = ?', [hymn])).id;
  await db().run("INSERT INTO lyric_timings (id, source_id, language, offset_ms, timings, created_by, org_id, updated_at) VALUES ('gone', ?, 'en', 0, '[]', NULL, ?, 1)", [source, id]);
  const hymnBefore = await count('SELECT COUNT(*) AS n FROM song_sections WHERE song_id = ? AND org_id IS NULL', [hymn]);
  const keptTimings = await count('SELECT COUNT(*) AS n FROM lyric_timings WHERE org_id IS NULL');

  for (const c of [leader]) assert.equal((await c.delJson(`/api/orgs/${id}`, { name: 'Short Lived' })).status, 403);
  assert.equal((await outsider.delJson(`/api/orgs/${id}`, { name: 'Short Lived' })).status, 404);
  for (const name of ['short lived', '', undefined, 'Short Lived ']) {
    const r = await admin.delJson(`/api/orgs/${id}`, { name });
    assert.deepEqual([r.status, r.json.error.code], [400, 'confirm_name'], String(name));
  }
  assert.equal((await admin.get(`/api/orgs/${id}`)).status, 200, 'still there');

  const r = await admin.delJson(`/api/orgs/${id}`, { name: 'Short Lived' });
  assert.equal(r.status, 200, r.text);
  for (const c of [admin, leader]) {
    assert.equal((await c.get(`/api/orgs/${id}`)).status, 404);
    assert.ok(!(await c.get('/api/me/orgs')).json.some((o) => o.id === id));
  }
  for (const table of ['setlists', 'org_members', 'org_invites', 'songs', 'song_sections', 'song_arrangements', 'lyric_timings']) {
    assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE org_id = ?`, [id]), 0, table);
  }
  assert.equal(await count('SELECT COUNT(*) AS n FROM setlist_items WHERE setlist_id = ?', [setlist]), 0);
  assert.equal(await count('SELECT COUNT(*) AS n FROM song_sections WHERE song_id = ?', [song]), 0);
  assert.equal((await outsider.post('/api/invites/redeem', { token: invite })).status, 404, 'its invite links are dead');
  // The hymn everyone sings, its lyrics and timings are untouched, and so is the other church.
  assert.equal(await count('SELECT COUNT(*) AS n FROM song_sections WHERE song_id = ? AND org_id IS NULL', [hymn]), hymnBefore);
  assert.equal(await count('SELECT COUNT(*) AS n FROM lyric_timings WHERE org_id IS NULL'), keptTimings);
  assert.equal((await admin.get(`/api/orgs/${org}`)).status, 200);
  // The log outlives the church.
  const last = await db().get("SELECT details FROM audit_log WHERE org_id = ? AND action = 'org.delete'", [id]);
  assert.deepEqual(JSON.parse(last.details), { name: 'Short Lived', members: 2, setlists: 1, songs: 1 });
});

test('the church demo can read its log but never rename, re-language or delete the demo church', async () => {
  const demo = client(srv.base);
  await demo.post('/api/auth/church-demo', { language: 'en' });
  const name = (await demo.get(`/api/orgs/${DEMO_ORG_ID}`)).json.name;
  for (const [method, body] of [['patch', { default_language: 'ne' }], ['delJson', { name }]]) {
    const r = await demo[method](`/api/orgs/${DEMO_ORG_ID}`, body);
    assert.deepEqual([r.status, r.json.error.code], [403, 'demo_not_allowed'], method);
  }
  assert.equal((await demo.get(`/api/orgs/${DEMO_ORG_ID}/audit`)).status, 200);
  assert.equal((await demo.putJson(`/api/orgs/${DEMO_ORG_ID}/demo-role`, { role: 'leader' })).status, 200);
  assert.equal((await demo.get(`/api/orgs/${DEMO_ORG_ID}/audit`)).status, 403, 'previewing a leader');
  assert.equal((await demo.get(`/api/orgs/${org}/audit`)).status, 404);
});
