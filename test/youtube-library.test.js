// YouTube songs in playlists and Liked Songs (Q15): a video goes by
// "yt:<source id>" wherever a track goes by its id.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { startTestServer, login, signup, client } from './helpers.js';
import { openDb } from '../server/db.js';
import { YOUTUBE_IDS } from '../scripts/generate.js';
import { youtubeTrack } from '../public/js/api.js';

const VIDEO = 'eov9K7ALYKk'; // Carry My Cross
const SOURCE = YOUTUBE_IDS.source(VIDEO);
const YT = `yt:${SOURCE}`;
let srv, db, tracks;
before(async () => {
  srv = await startTestServer();
  db = srv.app.store;
  tracks = (await db.all('SELECT id FROM tracks ORDER BY id LIMIT 4')).map((r) => r.id);
});
after(() => srv?.close());

const ids = (list) => list.map((x) => x.id);
const available = (on) => db.run('UPDATE song_sources SET available = ? WHERE id = ?', [on ? 1 : 0, SOURCE]);

/** A second video, of a song made for a test. → its "yt:" id */
async function addVideo(n, { org = null } = {}) {
  await db.run("INSERT INTO songs (id, title, artist, language, public_domain, org_id, created_at, updated_at) VALUES (?, ?, 'Choir', 'en', 0, ?, 0, 0)", [`ytsong-${n}`, `Song ${n}`, org]);
  await db.run("INSERT INTO song_sources (id, song_id, source, youtube_video_id, kind, available) VALUES (?, ?, 'youtube', ?, 'official', 1)", [`ytsrc-${n}`, `ytsong-${n}`, `video00000${n}`]);
  await db.run("INSERT INTO youtube_video_cache (video_id, title, channel_title, thumbnail_url, duration_ms, embeddable, fetched_at) VALUES (?, ?, 'A channel', 'https://i.ytimg.com/x.jpg', 1000, 1, 0)", [`video00000${n}`, `Video ${n}`]);
  return `yt:ytsrc-${n}`;
}

test('a playlist takes videos between tracks, in the shape the player uses', async () => {
  const c = await signup(srv.base, 'mixer');
  const p = (await c.post('/api/playlists', { name: 'Mixed', track_ids: [tracks[0], YT, tracks[1]] })).json;
  assert.deepEqual(ids(p.tracks), [tracks[0], YT, tracks[1]]);
  assert.deepEqual(p.tracks.map((x) => x.position), [0, 1, 2]);
  const { song, source } = (await c.get(`/api/sources/${SOURCE}`)).json;
  const { position, added_at: addedAt, ...item } = p.tracks[1];
  assert.deepEqual(item, youtubeTrack(song, source), 'what the player makes of the source itself');
  assert.ok(position === 1 && addedAt > 0);
  assert.equal(p.track_count, 3);
  assert.ok(Number.isFinite(p.duration_ms));

  assert.deepEqual((await c.post(`/api/playlists/${p.id}/tracks`, { track_ids: [YT, tracks[2], 'yt:nope', 'yt:', 'nope'] })).json, { added: 2 });
  let got = (await c.get(`/api/playlists/${p.id}`)).json;
  assert.deepEqual(ids(got.tracks), [tracks[0], YT, tracks[1], YT, tracks[2]], 'the same video twice is fine, as for tracks');
  got = (await c.post(`/api/playlists/${p.id}/move`, { from: 1, to: 4 })).json;
  assert.deepEqual(ids(got.tracks), [tracks[0], tracks[1], YT, tracks[2], YT]);
  await c.del(`/api/playlists/${p.id}/tracks/2`);
  got = (await c.get(`/api/playlists/${p.id}`)).json;
  assert.deepEqual(got.tracks.map((x) => [x.id, x.position]), [[tracks[0], 0], [tracks[1], 1], [tracks[2], 2], [YT, 3]]);
  assert.equal((await c.post('/api/playlists', { name: 'Only a video', track_ids: [YT] })).json.tracks[0].id, YT);
});

test('a video that is taken out leaves the list, keeps its place, and can be moved around', async () => {
  const c = await signup(srv.base, 'gapper');
  const p = (await c.post('/api/playlists', { name: 'Gap', track_ids: [tracks[0], YT, tracks[1], tracks[2]] })).json;
  await c.put(`/api/me/liked/${YT}`);
  const list = async () => (await c.get(`/api/playlists/${p.id}`)).json.tracks.map((x) => [x.id, x.position]);
  try {
    await available(false);
    assert.deepEqual(await list(), [[tracks[0], 0], [tracks[1], 2], [tracks[2], 3]]);
    assert.equal((await c.post(`/api/playlists/${p.id}/move`, { from: 3, to: 2 })).status, 200);
    assert.deepEqual(await list(), [[tracks[0], 0], [tracks[2], 2], [tracks[1], 3]]);
    assert.equal((await c.del(`/api/playlists/${p.id}/tracks/0`)).status, 200);
    assert.deepEqual(await list(), [[tracks[2], 1], [tracks[1], 2]], 'the hidden video is now first');
    assert.deepEqual(((await c.get('/api/me/liked')).json.tracks), []);
    assert.equal((await c.get('/api/me/library')).json.liked_count, 0);
    assert.deepEqual((await c.post(`/api/playlists/${p.id}/tracks`, { track_ids: [YT] })).json, { added: 0 });
    const other = await signup(srv.base, 'late');
    assert.equal((await other.put(`/api/me/liked/${YT}`)).status, 404);
  } finally { await available(true); }
  assert.deepEqual(await list(), [[YT, 0], [tracks[2], 1], [tracks[1], 2]]);
  assert.equal((await c.get('/api/me/library')).json.liked_count, 1);
  // YouTube's data gone (30-day rule): nothing of YouTube's to show.
  const cached = await db.get('SELECT * FROM youtube_video_cache WHERE video_id = ?', [VIDEO]);
  await db.run('UPDATE youtube_video_cache SET embeddable = 0 WHERE video_id = ?', [VIDEO]);
  assert.deepEqual(ids((await c.get(`/api/playlists/${p.id}`)).json.tracks), [tracks[2], tracks[1]]);
  await db.run('UPDATE youtube_video_cache SET embeddable = ? WHERE video_id = ?', [cached.embeddable, VIDEO]);
});

test('positions stay usable when a song is deleted', async () => {
  const c = await signup(srv.base, 'deleted');
  const gone = await addVideo(1);
  const p = (await c.post('/api/playlists', { name: 'Holes', track_ids: [tracks[0], gone, tracks[1], tracks[2]] })).json;
  await c.put(`/api/me/liked/${gone}`);
  assert.equal((await c.get('/api/me/library')).json.liked_count, 1);
  await db.run("DELETE FROM songs WHERE id = 'ytsong-1'");
  const got = (await c.get(`/api/playlists/${p.id}`)).json;
  assert.deepEqual(got.tracks.map((x) => [x.id, x.position]), [[tracks[0], 0], [tracks[1], 2], [tracks[2], 3]]);
  assert.equal((await c.post(`/api/playlists/${p.id}/move`, { from: 0, to: 1 })).status, 400, 'no entry there any more');
  const moved = (await c.post(`/api/playlists/${p.id}/move`, { from: 3, to: 0 })).json;
  assert.deepEqual(moved.tracks.map((x) => [x.id, x.position]), [[tracks[2], 0], [tracks[0], 1], [tracks[1], 2]]);
  assert.deepEqual((await c.get('/api/me/liked/ids')).json.ids, []);
  for (const bad of [{ from: '0', to: 1 }, { from: 0, to: 9 }, { from: -1, to: 0 }, { from: 0.5, to: 1 }, {}]) {
    assert.equal((await c.post(`/api/playlists/${p.id}/move`, bad)).status, 400, JSON.stringify(bad));
  }
});

test('liking a video: in Liked Songs with the tracks, newest first', async () => {
  const c = await signup(srv.base, 'heart');
  await c.put(`/api/me/liked/${tracks[0]}`);
  assert.equal((await c.put(`/api/me/liked/${encodeURIComponent(YT)}`)).status, 200);
  assert.equal((await c.put(`/api/me/liked/${YT}`)).status, 200, 'again is fine');
  await c.put(`/api/me/liked/${tracks[1]}`);
  // One after the other, whatever the clock's resolution.
  const me = (await c.get('/api/me')).json.id;
  await db.run('UPDATE liked_tracks SET added_at = CASE track_id WHEN ? THEN 1 ELSE 3 END WHERE user_id = ?', [tracks[0], me]);
  await db.run('UPDATE liked_sources SET added_at = 2 WHERE user_id = ?', [me]);

  const liked = (await c.get('/api/me/liked')).json.tracks;
  assert.deepEqual(liked.map((x) => [x.id, x.added_at]), [[tracks[1], 3], [YT, 2], [tracks[0], 1]]);
  assert.equal(liked[1].youtube.videoId, VIDEO);
  assert.equal(liked[1].title, 'Carry My Cross');
  assert.deepEqual((await c.get('/api/me/liked/ids')).json.ids.sort(), [tracks[0], tracks[1], YT].sort());
  assert.equal((await c.get('/api/me/library')).json.liked_count, 3);
  assert.equal((await c.put('/api/me/liked/yt:nope')).status, 404);
  assert.equal((await client(srv.base).put(`/api/me/liked/${YT}`)).status, 401);

  assert.equal((await c.del(`/api/me/liked/${YT}`)).status, 200);
  assert.deepEqual(ids((await c.get('/api/me/liked')).json.tracks), [tracks[1], tracks[0]]);
  assert.equal((await c.get('/api/me/library')).json.liked_count, 2);
  // Recommendations are made from tracks alone and cope with a library that holds videos.
  await c.put(`/api/me/liked/${YT}`);
  assert.equal((await c.get('/api/home')).status, 200);
});

test('GET /api/tracks answers for videos too, in the order asked', async () => {
  const c = await signup(srv.base, 'batch');
  const got = (await c.get(`/api/tracks?ids=${[YT, tracks[1], 'yt:nope', tracks[0]].map(encodeURIComponent).join(',')}`)).json.tracks;
  assert.deepEqual(ids(got), [YT, tracks[1], tracks[0]]);
  assert.equal(got[0].youtube.sourceId, SOURCE);
});

test('a church song’s video is its members’ only, even in a public playlist', async () => {
  const member = await signup(srv.base, 'member');
  const stranger = await signup(srv.base, 'stranger');
  const me = (await member.get('/api/me')).json.id;
  await db.run("INSERT INTO orgs (id, name, default_language, created_by, created_at) VALUES ('org-yt', 'Hidden', 'en', ?, 0)", [me]);
  await db.run("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('org-yt', ?, 'member', 0)", [me]);
  const ours = await addVideo(2, { org: 'org-yt' });

  assert.equal((await stranger.put(`/api/me/liked/${ours}`)).status, 404);
  assert.deepEqual((await stranger.post('/api/playlists', { name: 'Theirs', track_ids: [ours] })).json.tracks, []);
  assert.deepEqual((await stranger.get(`/api/tracks?ids=${ours}`)).json.tracks, []);

  assert.equal((await member.put(`/api/me/liked/${ours}`)).status, 200);
  const p = (await member.post('/api/playlists', { name: 'Ours', is_public: true, track_ids: [tracks[0], ours] })).json;
  assert.deepEqual(ids(p.tracks), [tracks[0], ours]);
  const seen = (await stranger.get(`/api/playlists/${p.id}`)).json;
  assert.deepEqual(ids(seen.tracks), [tracks[0]]);
  assert.doesNotMatch(JSON.stringify(seen), /Song 2|Video 2|video000002/);

  // After leaving the church, its song is gone from their own lists too.
  await db.run("DELETE FROM org_members WHERE org_id = 'org-yt'");
  assert.deepEqual(ids((await member.get(`/api/playlists/${p.id}`)).json.tracks), [tracks[0]]);
  assert.deepEqual((await member.get('/api/me/liked')).json.tracks, []);
});

test('a hymnal’s hymn drops out of lists when its permission is taken back', async () => {
  const c = await signup(srv.base, 'singer');
  const hymn = await addVideo(3);
  await db.run("INSERT INTO hymnals (id, name, language, permission_note, permission_at, org_id, created_at) VALUES ('h-yt', 'Book', 'en', 'yes', 0, NULL, 0)");
  await db.run("INSERT INTO hymnal_entries (hymnal_id, number, song_id) VALUES ('h-yt', 1, 'ytsong-3')");
  const p = (await c.post('/api/playlists', { name: 'Hymns', track_ids: [hymn] })).json;
  await c.put(`/api/me/liked/${hymn}`);
  assert.deepEqual(ids(p.tracks), [hymn]);
  await db.run("UPDATE hymnals SET permission_note = NULL WHERE id = 'h-yt'");
  assert.deepEqual((await c.get(`/api/playlists/${p.id}`)).json.tracks, []);
  assert.deepEqual((await c.get('/api/me/liked')).json.tracks, []);
  assert.equal((await c.put(`/api/me/liked/${hymn}`)).status, 404);
});

test('the demo reset and account deletion take videos out of the library', async () => {
  const demo = client(srv.base);
  assert.equal((await demo.post('/api/auth/demo', { language: 'en' })).status, 200);
  await demo.put(`/api/me/liked/${YT}`);
  assert.ok((await demo.get('/api/me/liked/ids')).json.ids.includes(YT));
  assert.equal((await client(srv.base).post('/api/auth/demo', { language: 'en' })).status, 200);
  assert.ok(!(await demo.get('/api/me/liked/ids')).json.ids.includes(YT));

  const c = await signup(srv.base, 'leaver');
  const me = (await c.get('/api/me')).json.id;
  await c.put(`/api/me/liked/${YT}`);
  await c.post('/api/playlists', { name: 'Last', track_ids: [YT] });
  const r = await c.delJson('/api/me', { password: 'correct horse battery' });
  assert.equal(r.status, 200, r.text);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM liked_sources WHERE user_id = ?', [me])).n, 0);
  assert.equal((await db.get('SELECT COUNT(*) AS n FROM playlists WHERE owner_id = ?', [me])).n, 0);
});

test('a database from before: playlists keep their entries, and take videos from then on', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainos-ytlib-'));
  const file = path.join(dir, 'old.db');
  try {
    fs.copyFileSync(path.join(srv.dataDir, 'ainos.db'), file); // may miss the WAL; the generated catalog is enough
    let old = new DatabaseSync(file);
    old.exec(`PRAGMA foreign_keys = OFF;
      DROP TABLE liked_sources; DROP TABLE playlist_tracks;
      CREATE TABLE playlist_tracks (id INTEGER PRIMARY KEY, playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE, track_id TEXT NOT NULL REFERENCES tracks(id), position INTEGER NOT NULL, added_at INTEGER NOT NULL);
      CREATE INDEX playlist_tracks_pos ON playlist_tracks(playlist_id, position);
      INSERT INTO playlists (id, owner_id, name, created_at, updated_at) VALUES ('p-old', NULL, 'Old', 0, 0);`);
    const ins = old.prepare("INSERT INTO playlist_tracks (id, playlist_id, track_id, position, added_at) VALUES (?, 'p-old', ?, ?, 5)");
    ins.run(7, tracks[1], 0);
    ins.run(4, tracks[0], 1);
    old.close();

    old = openDb(file);
    const list = () => old.prepare("SELECT id, track_id, source_id, position, added_at FROM playlist_tracks WHERE playlist_id = 'p-old' ORDER BY position").all().map((r) => ({ ...r }));
    const kept = [{ id: 7, track_id: tracks[1], source_id: null, position: 0, added_at: 5 }, { id: 4, track_id: tracks[0], source_id: null, position: 1, added_at: 5 }];
    assert.deepEqual(list(), kept);
    old.prepare("INSERT INTO playlist_tracks (playlist_id, source_id, position, added_at) VALUES ('p-old', ?, 2, 6)").run(SOURCE);
    assert.throws(() => old.exec("INSERT INTO playlist_tracks (playlist_id, position, added_at) VALUES ('p-old', 3, 6)"), /CHECK/);
    assert.throws(() => old.prepare("INSERT INTO playlist_tracks (playlist_id, track_id, source_id, position, added_at) VALUES ('p-old', ?, ?, 3, 6)").run(tracks[0], SOURCE), /CHECK/);
    old.close();
    old = openDb(file); // opening again changes nothing
    assert.deepEqual(list().slice(0, 2), kept);
    assert.equal(list().length, 3);
    old.prepare("DELETE FROM playlists WHERE id = 'p-old'").run();
    assert.deepEqual(list(), [], 'still goes with its playlist');
    old.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the demo account can like a song’s video and play it in a playlist', async () => {
  const c = await login(srv.base);
  const p = (await c.post('/api/playlists', { name: 'Demo mix', track_ids: [YT] })).json;
  assert.equal(p.is_public, false);
  assert.deepEqual(ids(p.tracks), [YT]);
  assert.equal((await c.del(`/api/playlists/${p.id}`)).status, 200);
});
