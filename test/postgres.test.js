// Postgres-specific behaviour, against real Postgres run in-process by PGlite
// (a dev dependency, never imported by the app): schema.pg.sql, and the
// deploy-time seed and catalog sync in scripts/seed-postgres.js. PGlite is
// not Supabase (no pooler, one role in practice), so a preview deployment
// stays the final check against the real thing.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { generateCatalog, HYMN_IDS, YOUTUBE_IDS, hymnTimings } from '../scripts/generate.js';
import { HYMNS } from '../scripts/hymns.js';
import { seedPostgres, schemaColumns } from '../scripts/seed-postgres.js';
import { ARTISTS, ALBUMS, TRACKS } from '../scripts/catalog-names.js';
import { toPg } from '../server/store.js';
import { resetChurchDemo, DEMO_ORG_ID, DEMO_PLACEHOLDERS } from '../server/demo.js';
import { importVideo, hideVideo } from '../server/youtube-import.js';
import { thumbnailUrl } from '../server/youtube.js';
import { deleteAccount } from '../server/account-routes.js';
import { importHymnal, removeHymnal, hymnSongId } from '../server/hymnal-import.js';
import { ATTRIBUTION_FIELDS } from '../server/attribution.js';
import { songOpen, userHymnals, hymnalEntries } from '../server/hymnals.js';
import { parseHymnLinks, linkHymns } from '../server/hymn-links.js';
import { Catalog } from '../server/catalog.js';
import { createSearch } from '../server/search.js';
import { sectionText } from '../server/util.js';
import { deleteOrg } from '../server/org-wipe.js';
import { referenceName } from '../public/js/bible-ref.js';

const PGlite = await import('@electric-sql/pglite').then((m) => m.PGlite, () => null);
const SKIP = !PGlite && 'needs npm install (@electric-sql/pglite, a dev dependency)';
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

/** pg's client interface (query(sql, params) → { rows, rowCount }, end()) over one PGlite database. */
function pgClient(db) {
  return {
    async query(sql, params) {
      if (params === undefined) { // may hold several statements (schema.pg.sql, BEGIN, …)
        const results = await db.exec(sql);
        const last = results[results.length - 1] || { rows: [] };
        return { rows: last.rows, rowCount: last.affectedRows ?? last.rows.length };
      }
      const r = await db.query(sql, params);
      return { rows: r.rows, rowCount: r.affectedRows ?? r.rows.length };
    },
    async end() {},
  };
}

const SCHEMA = fs.readFileSync(path.join(ROOT, 'server', 'schema.pg.sql'), 'utf8');
// Tables that only schema.pg.sql's own GRANT block gives ainos_app.
const BLOCK_GRANTED = /GRANT SELECT, INSERT, UPDATE, DELETE ON ([^;]*?) TO ainos_app/.exec(SCHEMA)[1].split(/,\s*/);

/**
 * A database set up like Supabase: the owner applies the schema, the app and
 * the deploy-time sync connect as ainos_app (BYPASSRLS, row-level grants). As
 * in production, ainos_app was granted the tables that existed when the role
 * was made (here: all but BLOCK_GRANTED) and relies on schema.pg.sql for the rest.
 * connectTo('owner') and connectTo('app') switch roles on the one PGlite session.
 */
async function newDatabase({ schema = true } = {}) {
  const db = new PGlite();
  await db.exec('CREATE ROLE ainos_app BYPASSRLS; GRANT USAGE ON SCHEMA public TO ainos_app');
  if (schema) {
    await db.exec(SCHEMA);
    await db.exec(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ainos_app;
      GRANT USAGE, SELECT, UPDATE ON ALL SEQUENCES IN SCHEMA public TO ainos_app;
      REVOKE ALL ON ${BLOCK_GRANTED.join(', ')} FROM ainos_app`);
  }
  const connectTo = async (url) => {
    await db.exec(url === 'owner' ? 'RESET ROLE' : 'SET ROLE ainos_app');
    return pgClient(db);
  };
  return { db, connectTo };
}
const quiet = () => {};
const seed = (pg, sqliteFile, opts = {}) => seedPostgres({ sqliteFile, databaseUrl: 'app', migrationUrl: 'owner', log: quiet, connectTo: pg.connectTo, ...opts });
const rows = async (pg, sql, params) => (await pg.db.query(sql, params)).rows;
const count = async (pg, sql, params) => Number((await rows(pg, sql, params))[0].n);

let dir, full, noHymns, oldNames;
before(async () => {
  if (SKIP) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainos-pg-'));
  await generateCatalog({ dataDir: dir, quick: true, quiet: true, simulatedUsers: 5 });
  full = path.join(dir, 'ainos.db');
  // The catalog under its original names, as production had it before the owner's picks.
  const entries = [ARTISTS, ALBUMS, TRACKS].flatMap((t) => Object.values(t));
  const saved = entries.map((e) => ({ pick: e.pick, custom: e.custom }));
  try {
    for (const e of entries) Object.assign(e, { pick: null, custom: null });
    const old = path.join(dir, 'old-names');
    await generateCatalog({ dataDir: old, quick: true, quiet: true, simulatedUsers: 5 });
    oldNames = path.join(old, 'ainos.db');
  } finally {
    entries.forEach((e, i) => Object.assign(e, saved[i]));
  }
  // The catalog as production has it before Phase 1: no hymns, songs or Hymns playlist.
  noHymns = path.join(dir, 'no-hymns.db');
  fs.copyFileSync(full, noHymns);
  const db = new DatabaseSync(noHymns);
  const hymnTracks = db.prepare("SELECT id FROM tracks WHERE genre = 'Hymn'").all().map((r) => r.id);
  const refs = [...hymnTracks, HYMN_IDS.artist, HYMN_IDS.album, HYMN_IDS.playlist];
  const marks = (list) => list.map(() => '?').join(', ');
  for (const table of ['lyric_timings', 'youtube_video_cache', 'song_arrangements', 'song_sections', 'song_sources', 'song_themes', 'song_aliases', 'songs']) db.prepare(`DELETE FROM ${table}`).run();
  db.prepare("DELETE FROM search_index WHERE kind = 'song'").run();
  db.prepare(`DELETE FROM playlist_tracks WHERE playlist_id = ?`).run(HYMN_IDS.playlist);
  db.prepare(`DELETE FROM playlists WHERE id = ?`).run(HYMN_IDS.playlist);
  db.prepare(`DELETE FROM search_index WHERE ref_id IN (${marks(refs)})`).run(...refs);
  db.prepare(`DELETE FROM track_files WHERE track_id IN (${marks(hymnTracks)})`).run(...hymnTracks);
  db.prepare("DELETE FROM tracks WHERE genre = 'Hymn'").run();
  db.prepare('DELETE FROM albums WHERE id = ?').run(HYMN_IDS.album);
  db.prepare('DELETE FROM artists WHERE id = ?').run(HYMN_IDS.artist);
  db.close();
});
after(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); });

/** A copy of the generated catalog with `edit(db)` applied. */
function editedCatalog(name, edit) {
  const file = path.join(dir, `${name}.db`);
  fs.copyFileSync(full, file);
  const db = new DatabaseSync(file);
  edit(db);
  db.close();
  return file;
}

test('schema.pg.sql applies, re-applies, and every table has row-level security and the app grant', { skip: SKIP }, async () => {
  const pg = await newDatabase({ schema: false });
  const sql = SCHEMA;
  await pg.db.exec(sql);
  await pg.db.exec(sql); // every statement must be safe to re-run
  const have = new Set((await rows(pg, "SELECT table_name || '.' || column_name AS k FROM information_schema.columns WHERE table_schema = 'public'")).map((r) => r.k));
  const missing = [...schemaColumns(sql)].flatMap(([t, cols]) => cols.map((c) => `${t}.${c}`)).filter((k) => !have.has(k));
  assert.deepEqual(missing, [], 'the deploy check would find every table and column');
  const tables = await rows(pg, "SELECT c.relname, c.relrowsecurity FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r'");
  assert.ok(tables.length >= 22);
  assert.deepEqual(tables.filter((t) => !t.relrowsecurity).map((t) => t.relname), [], 'row-level security on');
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM pg_policies WHERE schemaname = 'public'"), 0, 'and no policies');
  for (const t of ['rate_limits', 'audit_log', 'songs', 'song_aliases', 'song_themes', 'song_sources', 'song_sections', 'song_arrangements', 'song_scripture', 'user_settings']) {
    assert.equal((await rows(pg, "SELECT has_table_privilege('ainos_app', $1, 'SELECT,INSERT,UPDATE,DELETE') AS ok", [t]))[0].ok, true, `${t} granted`);
  }
});

test('an empty database is seeded with the whole catalog; a second run changes nothing', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  assert.deepEqual(await seed(pg, full), { seeded: true });
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM tracks'), 41);
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM songs WHERE public_domain = 1'), 8);
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM playlist_tracks WHERE playlist_id = $1', [HYMN_IDS.playlist]), 8);
  const again = await seed(pg, full);
  assert.deepEqual(again.synced, { inserted: 0, updated: 0, deleted: 0 });
});

test('production upgrade: a database seeded before the hymns gains them, and nothing else changes', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, noHymns);
  const editorialBefore = await rows(pg, 'SELECT playlist_id, track_id, position FROM playlist_tracks WHERE playlist_id IN (SELECT id FROM playlists WHERE owner_id IS NULL) ORDER BY playlist_id, position');
  const tracksBefore = await rows(pg, 'SELECT * FROM tracks ORDER BY id');
  const result = await seed(pg, full);
  assert.equal(result.added, 8);
  const src = new DatabaseSync(full, { readOnly: true });
  try {
    for (const table of ['tracks', 'track_files', 'artists', 'albums', 'songs', 'song_aliases', 'song_themes', 'song_sources', 'song_sections', 'song_arrangements', 'song_scripture',
      'youtube_video_cache', 'lyric_timings', 'search_index']) {
      assert.equal(await count(pg, `SELECT COUNT(*) AS n FROM ${table}`), src.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n, `${table} matches the generated catalog`);
    }
  } finally {
    src.close();
  }
  assert.deepEqual((await rows(pg, 'SELECT track_id FROM playlist_tracks WHERE playlist_id = $1 ORDER BY position', [HYMN_IDS.playlist])).map((r) => r.track_id),
    (await rows(pg, 'SELECT id FROM tracks WHERE album_id = $1 ORDER BY track_no', [HYMN_IDS.album])).map((r) => r.id), 'the Hymns playlist holds the album');
  const editorialAfter = await rows(pg, 'SELECT playlist_id, track_id, position FROM playlist_tracks WHERE playlist_id IN (SELECT id FROM playlists WHERE owner_id IS NULL) AND playlist_id <> $1 ORDER BY playlist_id, position', [HYMN_IDS.playlist]);
  assert.deepEqual(editorialAfter, editorialBefore, 'the six original editorial playlists are untouched');
  const tracksAfter = await rows(pg, "SELECT * FROM tracks WHERE genre <> 'Hymn' ORDER BY id");
  assert.deepEqual(tracksAfter, tracksBefore, 'original tracks, measurements included, are untouched');
  assert.deepEqual((await seed(pg, full)).synced, { inserted: 0, updated: 0, deleted: 0 }, 'and the next deploy changes nothing');
});

test('hymn edits follow the generator: measurements refresh, a dropped stanza goes; original tracks keep their values', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  let dropped;
  const edited = editedCatalog('edited', (db) => {
    db.prepare("UPDATE tracks SET duration_ms = duration_ms + 1000, loudness_lufs = loudness_lufs - 0.5 WHERE genre = 'Hymn' AND track_no = 1").run();
    db.prepare("UPDATE track_files SET bytes = bytes + 2 WHERE track_id IN (SELECT id FROM tracks WHERE genre = 'Hymn' AND track_no = 1)").run();
    db.prepare("UPDATE tracks SET loudness_lufs = loudness_lufs - 0.5, energy = 0 WHERE genre <> 'Hymn'").run();
    dropped = db.prepare("SELECT id FROM song_sections WHERE label = 'V4' ORDER BY id LIMIT 1").get().id;
    db.prepare('DELETE FROM song_sections WHERE id = ?').run(dropped);
  });
  const originals = await rows(pg, "SELECT id, loudness_lufs, energy FROM tracks WHERE genre <> 'Hymn' ORDER BY id");
  const r = await seed(pg, edited);
  assert.deepEqual(r.synced, { inserted: 0, updated: 3, deleted: 1 }, 'one hymn track + its two files updated, one stanza removed');
  assert.deepEqual(await rows(pg, "SELECT id, loudness_lufs, energy FROM tracks WHERE genre <> 'Hymn' ORDER BY id"), originals, 'original tracks keep their first-seed measurements');
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM song_sections WHERE id = $1', [dropped]), 0);
  assert.deepEqual((await seed(pg, full)).synced, { inserted: 1, updated: 3, deleted: 0 }, 'and back');
});

test('user and church rows survive every sync, even on the generator’s own songs and ids', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, noHymns);
  const user = Number((await rows(pg, "INSERT INTO users (username, display_name, created_at) VALUES ('grace', 'Grace', 0) RETURNING id"))[0].id);
  // A user playlist that happens to have the Hymns playlist's id (it can't in practice: ids are random).
  await pg.db.query("INSERT INTO playlists (id, owner_id, name, is_public, created_at, updated_at) VALUES ($1, $2, 'Mine', 0, 0, 0)", [HYMN_IDS.playlist, user]);
  await seed(pg, full);
  const songId = HYMN_IDS.song('amazing-grace');
  await pg.db.query("INSERT INTO song_sections (id, song_id, language, label, lines, org_id) VALUES ('church1', $1, 'en', 'V1', 'our own words', 'org-a')", [songId]);
  await pg.db.query(`INSERT INTO song_arrangements (id, song_id, org_id, name, section_order) VALUES ('church2', $1, 'org-a', 'Ours', '["V1"]')`, [songId]);
  const pruning = editedCatalog('pruning', (db) => db.prepare("DELETE FROM song_sections WHERE song_id = ? AND label = 'V4'").run(songId));
  await seed(pg, pruning);
  assert.deepEqual((await rows(pg, 'SELECT owner_id, name FROM playlists WHERE id = $1', [HYMN_IDS.playlist])).map((r) => [Number(r.owner_id), r.name]), [[user, 'Mine']], 'not renamed');
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM playlist_tracks WHERE playlist_id = $1', [HYMN_IDS.playlist]), 0, 'no hymns appended to it');
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM song_sections WHERE id = 'church1' AND lines = 'our own words'"), 1, 'church lyrics kept');
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM song_arrangements WHERE id = 'church2'"), 1, 'church arrangement kept');
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM song_sections WHERE song_id = $1 AND org_id IS NULL AND label = 'V4'", [songId]), 0, 'the global stanza was pruned');
});

test('a build missing tracks the database has: production refuses, preview skips only an older branch', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await assert.rejects(seed(pg, noHymns), /refusing to continue/, 'production refuses');
  assert.deepEqual(await seed(pg, noHymns, { lostTracks: 'warn' }), { seeded: false, skipped: true, lost: 8 }, 'preview: an older branch skips');
  const renamed = editedCatalog('renamed', (db) => {
    const { id } = db.prepare("SELECT id FROM tracks WHERE genre <> 'Hymn' ORDER BY id LIMIT 1").get();
    const to = 'Renamed000000000000000';
    db.exec('PRAGMA foreign_keys = OFF');
    db.prepare('UPDATE tracks SET id = ? WHERE id = ?').run(to, id);
    const referencing = db.prepare("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c ON c.name = 'track_id' WHERE m.type = 'table'").all();
    for (const { name } of referencing) db.prepare(`UPDATE ${name} SET track_id = ? WHERE track_id = ?`).run(to, id);
    db.prepare('UPDATE search_index SET ref_id = ? WHERE ref_id = ?').run(to, id);
  });
  await assert.rejects(seed(pg, renamed, { lostTracks: 'warn' }), /refusing to continue/, 'a changed id is refused even in preview');
});

test('renaming the catalog: a database seeded under the old names takes the new ones, search included, ids unchanged', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, oldNames);
  const before = await rows(pg, "SELECT id, title FROM tracks WHERE genre <> 'Hymn' ORDER BY id");
  const r = await seed(pg, full);
  assert.equal(r.added ?? 0, 0, 'no tracks added');
  const src = new DatabaseSync(full, { readOnly: true });
  try {
    for (const [table, cols] of [['artists', 'id, name'], ['albums', 'id, title'], ['tracks', 'id, title'], ['search_index', 'kind, ref_id, title, subtitle, folded']]) {
      const order = table === 'search_index' ? 'kind, ref_id' : 'id';
      const want = src.prepare(`SELECT ${cols} FROM ${table} ORDER BY ${order}`).all().map((o) => ({ ...o }));
      assert.deepEqual(await rows(pg, `SELECT ${cols} FROM ${table} ORDER BY ${order}`), want, `${table} has the new names`);
    }
  } finally {
    src.close();
  }
  const after = await rows(pg, "SELECT id, title FROM tracks WHERE genre <> 'Hymn' ORDER BY id");
  assert.deepEqual(after.map((t) => t.id), before.map((t) => t.id), 'same ids');
  assert.ok(after.every((t, i) => t.title !== before[i].title), 'every original track renamed');
  assert.deepEqual((await seed(pg, full)).synced, { inserted: 0, updated: 0, deleted: 0 });
});

test('Scripture references are seeded once per song; after that the admins’ edits survive deploys', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, noHymns);
  await seed(pg, full);
  const songId = HYMN_IDS.song('amazing-grace');
  const refsOf = async (id) => (await rows(pg, 'SELECT usfm_ref FROM song_scripture WHERE song_id = $1 ORDER BY position', [id])).map((r) => r.usfm_ref);
  assert.deepEqual(await refsOf(songId), ['EPH.2.8', '1CH.17.16', 'JHN.9.25'], 'seeded with the hymn');
  // An admin replaces the references (what PUT /api/songs/:id/scripture does).
  await pg.db.query('DELETE FROM song_scripture WHERE song_id = $1', [songId]);
  await pg.db.query("INSERT INTO song_scripture (song_id, section_label, usfm_ref, position) VALUES ($1, NULL, 'TIT.2.11', 0)", [songId]);
  const other = HYMN_IDS.song('abide-with-me');
  const otherBefore = await refsOf(other);
  await pg.db.query('DELETE FROM song_scripture WHERE song_id = $1 AND position > 0', [other]);
  assert.deepEqual((await seed(pg, full)).synced, { inserted: 0, updated: 0, deleted: 0 });
  assert.deepEqual(await refsOf(songId), ['TIT.2.11'], 'the edit survives the next deploy');
  assert.deepEqual(await refsOf(other), otherBefore.slice(0, 1), 'a trimmed list is not refilled');
  // Cleared to nothing by an admin (the PUT logs it): stays cleared.
  const cleared = HYMN_IDS.song('rock-of-ages');
  await pg.db.query('DELETE FROM song_scripture WHERE song_id = $1', [cleared]);
  await pg.db.query("INSERT INTO audit_log (id, action, target_type, target_id, created_at) VALUES ('a1', 'song.scripture.replace', 'song', $1, 0)", [cleared]);
  await seed(pg, full);
  assert.deepEqual(await refsOf(cleared), [], 'a cleared list is not refilled either');
});

test('Phases 3-4 on an existing database: the curated YouTube song and the hymn timings arrive; later deploys only refresh fetched_at', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  // Production before this change: the hymns, but no YouTube song, cache row, song search entries or timings.
  const before = editedCatalog('before-youtube', (db) => {
    db.prepare('DELETE FROM lyric_timings').run();
    db.prepare('DELETE FROM youtube_video_cache').run();
    db.prepare("DELETE FROM search_index WHERE kind = 'song'").run();
    db.prepare("DELETE FROM songs WHERE id IN (SELECT song_id FROM song_sources WHERE source = 'youtube')").run(); // its source goes with it
  });
  await seed(pg, before);
  const songId = YOUTUBE_IDS.song('eov9K7ALYKk');
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM songs WHERE id = $1', [songId]), 0);
  const r = await seed(pg, full);
  assert.equal(r.added, 0, 'no tracks added');
  assert.deepEqual((await rows(pg, 'SELECT title, artist, language, org_id, public_domain FROM songs WHERE id = $1', [songId])),
    [{ title: 'Carry My Cross', artist: 'Victory Worship', language: 'en', org_id: null, public_domain: 0 }]);
  assert.deepEqual((await rows(pg, 'SELECT id, source, track_id, youtube_video_id, kind, available FROM song_sources WHERE song_id = $1', [songId])),
    [{ id: YOUTUBE_IDS.source('eov9K7ALYKk'), source: 'youtube', track_id: null, youtube_video_id: 'eov9K7ALYKk', kind: 'lyric', available: 1 }]);
  const [cache] = await rows(pg, 'SELECT title, channel_title, thumbnail_url, embeddable, fetched_at FROM youtube_video_cache WHERE video_id = $1', ['eov9K7ALYKk']);
  assert.equal(cache.title, 'Carry My Cross - Official Lyric Video');
  assert.equal(cache.channel_title, 'Victory Worship');
  assert.equal(cache.thumbnail_url, 'https://i.ytimg.com/vi/eov9K7ALYKk/hqdefault.jpg');
  assert.equal(cache.embeddable, 1);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM search_index WHERE kind = 'song' AND ref_id = $1", [songId]), 1, 'searchable');
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM song_sections WHERE song_id = $1', [songId]), 0, 'no lyrics for a copyrighted song');
  for (const h of HYMNS) {
    const [t] = await rows(pg, 'SELECT source_id, language, org_id, timings FROM lyric_timings WHERE id = $1', [HYMN_IDS.timings(h.slug)]);
    assert.deepEqual({ ...t, timings: JSON.parse(t.timings) }, { source_id: HYMN_IDS.source(h.slug), language: 'en', org_id: null, timings: hymnTimings(h) }, h.slug);
  }
  assert.deepEqual((await seed(pg, full)).synced, { inserted: 0, updated: 0, deleted: 0 }, 'the same build again changes nothing');

  // The next deploy generates the catalog again: only the cache row's fetched_at moves.
  const later = editedCatalog('later', (db) => db.prepare('UPDATE youtube_video_cache SET fetched_at = fetched_at + 86400000').run());
  const tables = ['songs', 'song_sources', 'lyric_timings', 'search_index', 'song_sections'];
  const snapshot = async () => Object.fromEntries(await Promise.all(tables.map(async (t) => [t, await rows(pg, `SELECT * FROM ${t} ORDER BY 1, 2`)])));
  const was = await snapshot();
  assert.deepEqual((await seed(pg, later)).synced, { inserted: 0, updated: 1, deleted: 0 }, 'one row refreshed');
  const [refreshed] = await rows(pg, 'SELECT fetched_at FROM youtube_video_cache WHERE video_id = $1', ['eov9K7ALYKk']);
  assert.equal(Number(refreshed.fetched_at), Number(cache.fetched_at) + 86400000, 'fetched_at refreshed');
  assert.deepEqual(await snapshot(), was, 'nothing else changed');

  // A church's own timings for a hymn recording are never touched by the sync.
  await pg.db.query(`INSERT INTO lyric_timings (id, source_id, language, offset_ms, timings, org_id, updated_at) VALUES ('church-t', $1, 'en', 0, '[]', 'org-a', 0)`, [HYMN_IDS.source('amazing-grace')]);
  await seed(pg, full);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM lyric_timings WHERE id = 'church-t' AND timings = '[]'"), 1, 'church timings kept');
});

/** The app's Store interface (server/store.js) over one PGlite session, for code that takes a store. */
function pgStore(pg) {
  const mk = () => ({
    async all(sql, params = []) { return (await pg.db.query(toPg(sql), params)).rows; },
    async get(sql, params = []) { return (await pg.db.query(toPg(sql), params)).rows[0]; },
    async run(sql, params = []) { return { changes: (await pg.db.query(toPg(sql), params)).affectedRows ?? 0 }; },
  });
  const inner = { ...mk(), tx: (f) => f(inner) };
  return {
    ...mk(),
    async tx(fn) {
      await pg.db.exec('BEGIN');
      try { const out = await fn(inner); await pg.db.exec('COMMIT'); return out; } catch (err) { await pg.db.exec('ROLLBACK'); throw err; }
    },
  };
}

test('churches on an existing database: sessions gain demo_role, invites arrive, and the church demo resets with its placeholders', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  // A database from before role preview and invites, with a signed-in user.
  await pg.connectTo('owner');
  await pg.db.exec('DROP TABLE org_invites; ALTER TABLE sessions DROP COLUMN demo_role');
  const user = Number((await rows(pg, "INSERT INTO users (username, display_name, created_at) VALUES ('ruth', 'Ruth', 0) RETURNING id"))[0].id);
  await pg.db.query("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES ('h1', $1, 0, 9)", [user]);
  await pg.db.exec(SCHEMA);
  await pg.db.exec(SCHEMA);
  assert.deepEqual((await rows(pg, "SELECT token_hash, demo_role FROM sessions")).map((r) => [r.token_hash, r.demo_role]), [['h1', null]], 'the session survives the migration');
  assert.equal((await rows(pg, "SELECT has_table_privilege('ainos_app', 'org_invites', 'SELECT,INSERT,UPDATE,DELETE') AS ok"))[0].ok, true);

  // The church demo resets as the app's role, twice (placeholders are made once, then reused).
  await pg.connectTo('app');
  const store = pgStore(pg);
  const uid = await resetChurchDemo(store, { passwordHash: 'scrypt$x' });
  await pg.db.query("INSERT INTO org_invites (id, org_id, role, token_hash, created_at, expires_at, max_uses) VALUES ('i1', $1, 'member', 'th', 0, 1, 1)", [DEMO_ORG_ID]);
  assert.equal(await resetChurchDemo(store, { passwordHash: 'scrypt$x' }), uid);
  await pg.connectTo('owner');
  const members = await rows(pg, 'SELECT u.username, u.is_simulated, u.password_hash, m.role FROM org_members m JOIN users u ON u.id = m.user_id WHERE m.org_id = $1 ORDER BY u.username', [DEMO_ORG_ID]);
  assert.deepEqual(members.map((r) => [r.username, r.role, Number(r.is_simulated), r.password_hash]), [
    ['church-demo', 'admin', 0, 'scrypt$x'],
    ...DEMO_PLACEHOLDERS.map((p) => [p.username, p.role, 1, null]).sort((a, b) => a[0].localeCompare(b[0])),
  ]);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM users WHERE username LIKE 'church-demo-%'"), 3, 'made once');
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM org_invites WHERE org_id = $1', [DEMO_ORG_ID]), 0, 'invites wiped at reset');
});

test('the hymnbook on Postgres: setlist items gain their script column, and a hymnal imports, re-imports and outlives a deploy', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('owner');
  // A database from before: setlist items have no script, hymnals no credit.
  await pg.db.exec('ALTER TABLE setlist_items DROP COLUMN script; ALTER TABLE hymnals DROP COLUMN credit, DROP COLUMN license, DROP COLUMN license_url');
  await pg.db.exec(SCHEMA);
  await pg.db.exec(SCHEMA);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = 'setlist_items' AND column_name = 'script'"), 1);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = 'hymnals' AND column_name IN ('credit', 'license', 'license_url')"), 3);
  const checks = (await rows(pg, "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'setlist_items'::regclass AND contype = 'c'")).map((r) => r.def);
  assert.ok(checks.some((d) => d.includes('script') && d.includes('roman') && d.includes('both')), checks.join('\n'));

  // The import runs as the app's role, like the script with DATABASE_URL.
  await pg.connectTo('app');
  const store = pgStore(pg);
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'hymnal-sample.json'), 'utf8'));
  assert.deepEqual(await importHymnal(store, file, { now: 1 }), { id: 'sample-hymnal', name: file.name, hymns: 3, added: 3, updated: 0, removed: 0, pending: 0, keptRestricted: 0, wasPublic: false, isPublic: true, heldHidden: false });
  const again = await importHymnal(store, { ...file, hymns: file.hymns.slice(0, 2) }, { now: 2 });
  assert.deepEqual([again.added, again.updated, again.removed], [0, 2, 1]);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM hymnal_entries WHERE hymnal_id = 'sample-hymnal'"), 2);
  assert.deepEqual((await rows(pg, "SELECT credit, license, license_url FROM hymnals WHERE id = 'sample-hymnal'"))[0],
    { credit: file.credit, license: file.license, license_url: file.license_url });

  // A deploy's catalog sync leaves the hymnal's songs alone.
  await seed(pg, full);
  await pg.connectTo('owner');
  const kept = await rows(pg, 'SELECT id FROM songs WHERE id = ANY($1) ORDER BY id', [[hymnSongId('sample-hymnal', 1), hymnSongId('sample-hymnal', 2)]]);
  assert.equal(kept.length, 2);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM song_sections WHERE song_id = $1", [hymnSongId('sample-hymnal', 1)]), 3);

  await pg.connectTo('app');
  assert.deepEqual(await removeHymnal(pgStore(pg), 'sample-hymnal'), { id: 'sample-hymnal', name: file.name, songs: 2 });
  await pg.connectTo('owner');
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM hymnals WHERE id = 'sample-hymnal'"), 0);
});

test('hymn credits on an existing database: the songs columns arrive with their check, hold what an import writes, and outlive a deploy', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('owner');
  // A database from before the credits.
  await pg.db.exec(`ALTER TABLE songs ${ATTRIBUTION_FIELDS.map((c) => `DROP COLUMN ${c}`).join(', ')}`);
  await pg.db.exec(SCHEMA);
  await pg.db.exec(SCHEMA);
  const have = (await rows(pg, "SELECT column_name AS c FROM information_schema.columns WHERE table_name = 'songs' AND column_name = ANY($1)", [[...ATTRIBUTION_FIELDS]])).map((r) => r.c);
  assert.deepEqual(have.sort(), [...ATTRIBUTION_FIELDS].sort());
  const checks = (await rows(pg, "SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'songs'::regclass AND contype = 'c'")).map((r) => r.def);
  assert.equal(checks.filter((d) => d.includes('copyright_status')).length, 1, checks.join('\n'));
  assert.ok(checks.some((d) => ['public_domain', 'committee_attributed', 'licensed', 'restricted'].every((s) => d.includes(s))), checks.join('\n'));
  assert.equal(await count(pg, `SELECT COUNT(*) AS n FROM songs WHERE ${ATTRIBUTION_FIELDS.map((c) => `${c} IS NOT NULL`).join(' OR ')}`), 0, 'existing songs keep NULLs');

  // The import runs as the app's role.
  await pg.connectTo('app');
  const store = pgStore(pg);
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'hymnal-sample.json'), 'utf8'));
  Object.assign(file.hymns[0], { translator: 'Sample Translator', copyright_status: 'licensed', copyright_holder: 'Sample Publisher' });
  Object.assign(file.hymns[2], { copyright_status: 'restricted' });
  await importHymnal(store, file, { now: 1 });
  const credits = async (n) => (await rows(pg, `SELECT ${ATTRIBUTION_FIELDS.join(', ')} FROM songs WHERE id = $1`, [hymnSongId('sample-hymnal', n)]))[0];
  const one = { hymnal_source: file.hymnal_source, hymn_number: '1', category: 'bhajan', lyricist: null, translator: 'Sample Translator', copyright_status: 'licensed', copyright_holder: 'Sample Publisher', scripture_reference: null };
  const two = { hymnal_source: file.hymnal_source, hymn_number: '2', category: 'bhajan', lyricist: 'नमुना लेखक', translator: null, copyright_status: 'committee_attributed', copyright_holder: null, scripture_reference: null };
  assert.deepEqual(await credits(1), one);
  assert.deepEqual(await credits(2), two);
  await assert.rejects(pg.db.query("UPDATE songs SET copyright_status = 'unknown' WHERE id = $1", [hymnSongId('sample-hymnal', 1)]), /check constraint/);

  // The restricted hymn is closed on Postgres too, and open once the flag is off.
  const open = async () => (await rows(pg, toPg(`SELECT s.id FROM songs s WHERE s.id IN (?, ?) AND ${songOpen('s', []).sql} ORDER BY s.id`), [hymnSongId('sample-hymnal', 1), hymnSongId('sample-hymnal', 5)])).map((r) => r.id);
  const saved = process.env.EXCLUDE_RESTRICTED_LYRICS;
  try {
    delete process.env.EXCLUDE_RESTRICTED_LYRICS;
    assert.deepEqual(await open(), [hymnSongId('sample-hymnal', 1)]);
    process.env.EXCLUDE_RESTRICTED_LYRICS = '0';
    assert.deepEqual((await open()).sort(), [hymnSongId('sample-hymnal', 1), hymnSongId('sample-hymnal', 5)].sort());
  } finally {
    if (saved === undefined) delete process.env.EXCLUDE_RESTRICTED_LYRICS; else process.env.EXCLUDE_RESTRICTED_LYRICS = saved;
  }

  // A deploy's catalog sync leaves them alone.
  await seed(pg, full);
  await pg.connectTo('owner');
  assert.deepEqual(await credits(1), one);
  assert.deepEqual(await credits(2), two);
  await pg.connectTo('app');
  await removeHymnal(pgStore(pg), 'sample-hymnal');
});

test('pending permission on an existing database: the status check gains it, sessions gain admin_verified_at, and only admin mode reads pending hymns', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('owner');
  // A database from before: the four statuses, and no admin mode on sessions.
  const statusChecks = async () => (await rows(pg, "SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'songs'::regclass AND contype = 'c'"))
    .filter((r) => r.def.includes('copyright_status'));
  for (const c of await statusChecks()) await pg.db.exec(`ALTER TABLE songs DROP CONSTRAINT ${c.conname}`);
  await pg.db.exec(`ALTER TABLE songs ADD CONSTRAINT songs_copyright_status_check CHECK (copyright_status IN ('public_domain', 'committee_attributed', 'licensed', 'restricted'));
    ALTER TABLE sessions DROP COLUMN admin_verified_at`);
  const someSong = (await rows(pg, 'SELECT id FROM songs WHERE org_id IS NULL ORDER BY id LIMIT 1'))[0].id;
  await pg.db.query("UPDATE songs SET copyright_status = 'licensed' WHERE id = $1", [someSong]);
  await assert.rejects(pg.db.query("UPDATE songs SET copyright_status = 'pending_permission' WHERE id = $1", [someSong]), /check constraint/);
  await pg.db.exec(SCHEMA);
  await pg.db.exec(SCHEMA);
  const checks = await statusChecks();
  assert.equal(checks.length, 1, checks.map((c) => c.def).join('\n'));
  assert.ok(['public_domain', 'committee_attributed', 'licensed', 'restricted', 'pending_permission'].every((s) => checks[0].def.includes(s)), checks[0].def);
  assert.equal((await rows(pg, 'SELECT copyright_status FROM songs WHERE id = $1', [someSong]))[0].copyright_status, 'licensed', 'statuses kept');
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = 'sessions' AND column_name = 'admin_verified_at'"), 1);

  // As the app's role: an import of pending hymns without a permission note, then who sees what.
  await pg.connectTo('app');
  const store = pgStore(pg);
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'hymnal-sample.json'), 'utf8'));
  delete file.permission;
  file.copyright_status = 'pending_permission';
  assert.equal((await importHymnal(store, file, { now: 1 })).pending, 3);
  assert.deepEqual(await userHymnals(store, []), [], 'listeners: no hymnal');
  const asAdmin = await userHymnals(store, [], { admin: true });
  assert.deepEqual(asAdmin.map((h) => [h.id, h.entries, h.pending, h.public]), [['sample-hymnal', 3, 3, false]]);
  assert.deepEqual((await hymnalEntries(store, 'sample-hymnal')).length, 0);
  assert.deepEqual((await hymnalEntries(store, 'sample-hymnal', { admin: true })).map((e) => e.status), ['pending_permission', 'pending_permission', 'pending_permission']);
  const held = [1, 2, 5].map((n) => hymnSongId('sample-hymnal', n));
  assert.deepEqual(await rows(pg, toPg(`SELECT s.id FROM songs s WHERE s.id = ANY(?) AND ${songOpen('s', []).sql}`), [held]), []);
  const { search } = createSearch({ store, catalog: new Catalog(store) });
  for (const q of ['नमुना', 'पहिलो पदको', '1']) {
    const found = await search(q, { id: 0, username: 'nobody' });
    assert.ok(![...found.songs.items, ...found.songbook.items].some((s) => held.includes(s.id)), `not found by search "${q}"`);
  }
  await pg.connectTo('owner');
  await assert.rejects(pg.db.query("UPDATE songs SET copyright_status = 'pending' WHERE id = $1", [hymnSongId('sample-hymnal', 1)]), /check constraint/);
  await pg.connectTo('app');
  await removeHymnal(pgStore(pg), 'sample-hymnal');
});

test('English and Nepali only, on an existing database: old languages move to English, hymnals arrive, a deploy lists church songs in other languages', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('owner');
  // A database from before: no hymnals, old song languages in use.
  await pg.db.exec('DROP TABLE hymnal_entries; DROP TABLE hymnals; ALTER TABLE orgs DROP COLUMN hymnal_id');
  const user = Number((await rows(pg, "INSERT INTO users (username, display_name, language, created_at) VALUES ('maria', 'Maria', 'es', 0) RETURNING id"))[0].id);
  await pg.db.query("INSERT INTO orgs (id, name, default_language, created_by, created_at) VALUES ('o-old', 'Iglesia', 'es', $1, 0)", [user]);
  const artist = (await rows(pg, "SELECT id FROM artists WHERE language = 'en' ORDER BY id LIMIT 1"))[0].id;
  const nepali = (await rows(pg, "SELECT id FROM artists WHERE language = 'ne'")).map((r) => r.id);
  assert.equal(nepali.length, 1, 'Ossa is the Nepali artist');
  await pg.db.query("UPDATE artists SET language = 'hi' WHERE id = $1", [artist]);
  await pg.db.query("UPDATE tracks SET language = 'hi' WHERE artist_id = $1", [artist]);
  await pg.db.exec(`INSERT INTO songs (id, title, artist, language, org_id, created_at, updated_at) VALUES
      ('s-old-ja', 'Old', 'A', 'ja', NULL, 0, 0), ('s-church-es', 'Iglesia song', 'A', 'es', 'o-old', 0, 0);
    INSERT INTO song_sources (id, song_id, source, youtube_video_id, available) VALUES
      ('src-old-ja', 's-old-ja', 'youtube', 'jjjjjjjjjjj', 1), ('src-church-es', 's-church-es', 'youtube', 'eeeeeeeeeee', 1);`);
  await pg.db.exec(SCHEMA);
  await pg.db.exec(SCHEMA);

  assert.equal((await rows(pg, 'SELECT language FROM users WHERE id = $1', [user]))[0].language, 'en');
  assert.equal((await rows(pg, "SELECT default_language FROM orgs WHERE id = 'o-old'"))[0].default_language, 'en');
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM artists WHERE language NOT IN ('en', 'ne')"), 0);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM tracks WHERE language NOT IN ('en', 'ne')"), 0);
  assert.deepEqual((await rows(pg, "SELECT id, available FROM song_sources WHERE id IN ('src-old-ja', 'src-church-es') ORDER BY id")).map((r) => [r.id, Number(r.available)]),
    [['src-church-es', 1], ['src-old-ja', 0]], 'a global song in another language stops playing; a church song is left alone');
  assert.equal((await rows(pg, "SELECT language FROM songs WHERE id = 's-church-es'"))[0].language, 'es');
  for (const t of ['hymnals', 'hymnal_entries']) {
    assert.equal((await rows(pg, `SELECT has_table_privilege('ainos_app', '${t}', 'SELECT,INSERT,UPDATE,DELETE') AS ok`))[0].ok, true, t);
    assert.equal((await rows(pg, `SELECT relrowsecurity AS on FROM pg_class WHERE relname = '${t}'`))[0].on, true, t);
  }

  // A deploy keeps the catalog in English and Nepali and lists the church song left in Spanish.
  const lines = [];
  await seed(pg, full, { log: (l) => lines.push(l) });
  assert.ok(lines.some((l) => /Church songs in a language other than English or Nepali.*es 1/.test(l)), lines.join('\n'));
  assert.equal((await rows(pg, 'SELECT language FROM artists WHERE id = $1', [artist]))[0].language, 'en');
  assert.deepEqual((await rows(pg, "SELECT id FROM artists WHERE language = 'ne'")).map((r) => r.id), nepali);
});

test('live search on an existing database: search_cache arrives, the app role keeps one row per query and language, and a deploy leaves it alone', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('owner');
  await pg.db.exec('DROP TABLE search_cache');
  await pg.db.exec(SCHEMA);
  await pg.db.exec(SCHEMA);
  assert.equal((await rows(pg, "SELECT has_table_privilege('ainos_app', 'search_cache', 'SELECT,INSERT,UPDATE,DELETE') AS ok"))[0].ok, true);
  assert.equal((await rows(pg, "SELECT relrowsecurity AS on FROM pg_class WHERE relname = 'search_cache'"))[0].on, true);

  await pg.connectTo('app');
  const store = pgStore(pg);
  const save = (q, lang, ids, at) => store.run(`INSERT INTO search_cache (query_folded, language, results, fetched_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (query_folded, language) DO UPDATE SET results = excluded.results, fetched_at = excluded.fetched_at`, [q, lang, JSON.stringify(ids), at]);
  await save('way maker', 'en', [], 1);
  await save('way maker', 'en', ['abcdefghijk'], 2);
  await save('way maker', 'es', [], 3);
  const saved = await store.all('SELECT language, results, fetched_at FROM search_cache ORDER BY language');
  assert.deepEqual(saved.map((r) => [r.language, r.results, Number(r.fetched_at)]), [['en', '["abcdefghijk"]', 2], ['es', '[]', 3]]);

  // The generated catalog has no such table rows: a deploy's catalog sync never touches them.
  await seed(pg, full);
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM search_cache'), 2);
});

test('the YouTube importer on Postgres, as the app role: add, match, repeat, hide; a deploy keeps what it added', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('app');
  const store = pgStore(pg);
  const video = (videoId, title, over = {}) => ({ videoId, title, channelId: 'UCx', channelTitle: 'Sinach', thumbnail: thumbnailUrl(videoId), durationMs: 240_000,
    embeddable: true, public: true, live: false, categoryId: '10', defaultLanguage: 'en', ...over });
  const first = await importVideo(store, video('pgvid000001', '100% Way_Maker (Official Lyric Video)'), { now: 5000 });
  assert.equal(first.status, 'added');
  assert.equal(first.createdSong, true);
  const live = await importVideo(store, video('pgvid000002', '100% WAY_MAKER [Live] | Sinach'));
  assert.deepEqual([live.status, live.createdSong, live.songId], ['added', false, first.songId], 'matched through search_index with LIKE wildcards escaped');
  assert.equal((await importVideo(store, video('pgvid000003', '100% WayXMaker'))).createdSong, true, '"_" is not "any character"');
  const again = await importVideo(store, video('pgvid000001', 'Renamed on YouTube'), { now: 9000 });
  assert.equal(again.status, 'exists');
  assert.deepEqual((await rows(pg, "SELECT title, fetched_at FROM youtube_video_cache WHERE video_id = 'pgvid000001'")).map((r) => [r.title, Number(r.fetched_at)]), [['Renamed on YouTube', 9000]]);
  assert.equal(await hideVideo(store, 'pgvid000002'), true);
  assert.equal((await importVideo(store, video('pgvid000002', 'x'))).status, 'hidden');
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM audit_log WHERE action LIKE 'youtube.%'"), 4);

  // The next deploy's catalog sync leaves live-added songs, sources, cache rows and search entries alone.
  await seed(pg, full);
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM songs WHERE id = $1', [first.songId]), 1);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM song_sources WHERE youtube_video_id LIKE 'pgvid%'"), 3);
  assert.deepEqual((await rows(pg, "SELECT title, fetched_at FROM youtube_video_cache WHERE video_id = 'pgvid000001'")).map((r) => [r.title, Number(r.fetched_at)]), [['Renamed on YouTube', 9000]]);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM search_index WHERE kind = 'song' AND ref_id = $1", [first.songId]), 1);
});

test('deleting an account on Postgres, as the app role: the person’s rows go, the church’s stay unnamed', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('app');
  const store = pgStore(pg);
  const uid = Number((await rows(pg, "INSERT INTO users (username, display_name, created_at) VALUES ('naomi', 'Naomi', 0) RETURNING id"))[0].id);
  const other = Number((await rows(pg, "INSERT INTO users (username, display_name, created_at) VALUES ('boaz', 'Boaz', 0) RETURNING id"))[0].id);
  await pg.db.query("INSERT INTO orgs (id, name, default_language, created_by, created_at) VALUES ('o1', 'Bethlehem', 'en', $1, 0)", [uid]);
  await pg.db.query("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('o1', $1, 'admin', 0)", [uid]);
  await pg.db.query("INSERT INTO setlists (id, org_id, name, created_by, updated_at) VALUES ('s1', 'o1', 'Harvest', $1, 0)", [uid]);
  await pg.db.query("INSERT INTO audit_log (id, org_id, user_id, action, target_type, target_id, created_at) VALUES ('a1', 'o1', $1, 'member.role', 'user', $2, 0)", [uid, String(uid)]);
  await pg.db.query("INSERT INTO events (user_id, device_id, type, client_ts, server_ts) VALUES ($1, 'd', 'play_start', 0, 0)", [uid]);
  await pg.db.query("INSERT INTO playlists (id, owner_id, name, description, color, is_public, created_at, updated_at) VALUES ('p1', $1, 'Gleaning', '', '#000000', 1, 0, 0)", [uid]);
  await pg.db.query("INSERT INTO search_index (kind, ref_id, title, subtitle, folded) VALUES ('playlist', 'p1', 'Gleaning', '', ' gleaning')");

  await assert.rejects(store.tx((t) => deleteAccount(t, uid)), (e) => e.code === 'last_admin');
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM users WHERE id = $1', [uid]), 1, 'rolled back');
  await pg.db.query("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('o1', $1, 'admin', 0)", [other]);
  await store.tx((t) => deleteAccount(t, uid));

  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM users WHERE id = $1', [uid]), 0);
  for (const table of ['events', 'org_members', 'audit_log']) assert.equal(await count(pg, `SELECT COUNT(*) AS n FROM ${table} WHERE user_id = $1`, [uid]), 0, table);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM playlists WHERE id = 'p1'"), 0);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM search_index WHERE ref_id = 'p1'"), 0);
  assert.deepEqual(await rows(pg, "SELECT name, created_by FROM setlists WHERE id = 's1'"), [{ name: 'Harvest', created_by: null }]);
  assert.equal(Number((await rows(pg, "SELECT created_by FROM orgs WHERE id = 'o1'"))[0].created_by), 0);
  assert.deepEqual(await rows(pg, "SELECT user_id, target_id FROM audit_log WHERE id = 'a1'"), [{ user_id: null, target_id: null }]);
  await pg.connectTo('owner');
});

test('search by words, Scripture, theme and hymn number, and deleting a church, on Postgres as the app role', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('app');
  const store = pgStore(pg);
  const catalog = new Catalog(store);
  const { search } = createSearch({ store, catalog });
  const uid = Number((await rows(pg, "INSERT INTO users (username, display_name, created_at) VALUES ('phoebe', 'Phoebe', 0) RETURNING id"))[0].id);
  const stranger = { id: uid + 1 };
  const user = { id: uid };
  await pg.db.query("INSERT INTO orgs (id, name, default_language, created_by, created_at) VALUES ('o2', 'Cenchreae', 'en', $1, 0)", [uid]);
  await pg.db.query("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES ('o2', $1, 'admin', 0)", [uid]);
  await pg.db.query("INSERT INTO songs (id, title, artist, language, public_domain, org_id, created_by, created_at, updated_at) VALUES ('own1', 'Zebulun Rising', 'Choir', 'en', 0, 'o2', $1, 0, 0)", [uid]);
  await pg.db.query("INSERT INTO song_sections (id, song_id, language, label, lines, folded, org_id) VALUES ('sec1', 'own1', 'en', 'V1', 'By quiet zephyr rivers', $1, 'o2')", [sectionText(['By quiet zephyr rivers'])]);
  await pg.db.query("INSERT INTO song_arrangements (id, song_id, org_id, name, section_order) VALUES ('arr1', 'own1', 'o2', 'Default', '[\"V1\"]')");
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'hymnal-sample.json'), 'utf8'));
  await importHymnal(store, file, { now: 1 });

  const grace = HYMNS.find((h) => h.slug === 'amazing-grace');
  const item = (r, id) => [...r.songs.items, ...r.songbook.items].find((s) => s.id === id);
  assert.equal(item(await search('saved a wretch', user), HYMN_IDS.song(grace.slug)).match.kind, 'lyrics');
  const withRef = HYMNS.find((h) => h.scripture?.length);
  assert.equal(item(await search(referenceName(withRef.scripture[0]), user), HYMN_IDS.song(withRef.slug)).match.kind, 'scripture');
  assert.ok((await search(grace.themes[0], user)).songs.items.some((s) => s.match?.kind === 'theme' || s.match?.kind === 'lyrics'));
  assert.ok((await catalog.themes()).find((x) => x.theme === grace.themes[0]).songs > 0);
  for (const q of ['zebulun', 'quiet zephyr']) {
    assert.deepEqual(item(await search(q, user), 'own1').org, { id: 'o2', name: 'Cenchreae' }, q);
    assert.equal(item(await search(q, stranger), 'own1'), undefined, q);
  }
  const first = hymnSongId('sample-hymnal', 1);
  assert.equal((await search('hymn 1', user)).songbook.items[0].id, first);
  assert.deepEqual((await search('hymn 1', stranger)).songbook.items[0].hymnal, { id: 'sample-hymnal', name: file.name, number: 1 });

  // Linking a hymn's video, then it is a song with a recording.
  const link = { videoId: 'pgvid000009', title: 'Bhajan', channelId: 'UCx', channelTitle: 'C', thumbnail: thumbnailUrl('pgvid000009'), durationMs: 1000, embeddable: true, public: true, live: false };
  const linked = await linkHymns({ store, youtube: { videoDetails: async () => ({ ok: true, videos: [link] }) } }, 'sample-hymnal', parseHymnLinks('1, pgvid000009').links);
  assert.deepEqual(linked.results.map((r) => r.status), ['added']);
  const played = (await search('hymn 1', user)).songs.items.find((s) => s.id === first);
  assert.equal(played.sources[0].youtube.videoId, 'pgvid000009');
  assert.equal(played.hymnal.number, 1, 'still known by its number');

  await store.tx((t) => deleteOrg(t, 'o2'));
  for (const [table, where] of [['orgs', "id = 'o2'"], ['org_members', "org_id = 'o2'"], ['songs', "id = 'own1'"], ['song_sections', "song_id = 'own1'"], ['song_arrangements', "song_id = 'own1'"]]) {
    assert.equal(await count(pg, `SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`), 0, table);
  }
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM songs WHERE id = $1', [HYMN_IDS.song(grace.slug)]), 1, 'shared songs stay');
  assert.deepEqual((await search('quiet zephyr', user)).songbook.items, []);
  await pg.connectTo('owner');
});

test('YouTube songs in playlists and Liked Songs, on an existing database, as the app role', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('owner');
  // A database from before: playlists of tracks only, and no liked_sources.
  await pg.db.exec('DROP TABLE liked_sources; ALTER TABLE playlist_tracks DROP COLUMN source_id; ALTER TABLE playlist_tracks ALTER COLUMN track_id SET NOT NULL');
  const uid = Number((await rows(pg, "INSERT INTO users (username, display_name, created_at) VALUES ('jubal', 'Jubal', 0) RETURNING id"))[0].id);
  const [a, b] = (await rows(pg, 'SELECT id FROM tracks ORDER BY id LIMIT 2')).map((r) => r.id);
  await pg.db.query("INSERT INTO playlists (id, owner_id, name, description, color, is_public, created_at, updated_at) VALUES ('p9', $1, 'Harp', '', '#000000', 1, 0, 0)", [uid]);
  await pg.db.query("INSERT INTO playlist_tracks (playlist_id, track_id, position, added_at) VALUES ('p9', $1, 0, 5), ('p9', $2, 1, 5)", [a, b]);
  const all = () => rows(pg, 'SELECT id, playlist_id, track_id, position, added_at FROM playlist_tracks ORDER BY id');
  const before = await all();
  await seed(pg, full); // a deploy applies the schema
  await pg.connectTo('owner');
  await pg.db.exec(SCHEMA); // and again
  assert.deepEqual(await all(), before, 'every entry keeps its id, track and position');
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM playlist_tracks WHERE source_id IS NOT NULL'), 0);

  await pg.connectTo('app');
  const catalog = new Catalog(pgStore(pg));
  const source = (await rows(pg, "SELECT id FROM song_sources WHERE source = 'youtube' AND available = 1 ORDER BY id LIMIT 1"))[0].id;
  await pg.db.query("INSERT INTO playlist_tracks (playlist_id, source_id, position, added_at) VALUES ('p9', $1, 2, 6)", [source]);
  await pg.db.query('INSERT INTO liked_sources (user_id, source_id, added_at) VALUES ($1, $2, 2)', [uid, source]);
  await pg.db.query('INSERT INTO liked_tracks (user_id, track_id, added_at) VALUES ($1, $2, 3)', [uid, a]);
  const yt = `yt:${source}`;
  const p = await catalog.playlist('p9', []);
  assert.deepEqual(p.tracks.map((x) => [x.id, x.position]), [[a, 0], [b, 1], [yt, 2]]);
  assert.ok(p.tracks[2].youtube.videoId && Number.isInteger(p.tracks[2].duration_ms));
  assert.ok(p.covers.length > 0);
  assert.deepEqual((await catalog.liked(uid, ['some-church'])).map((x) => [x.id, x.added_at]), [[a, 3], [yt, 2]]);
  assert.equal(await catalog.likedVideoCount(uid, []), 1);
  assert.deepEqual((await catalog.itemsByIds([yt, b, 'yt:nope'], [])).map((x) => x.id), [yt, b]);
  for (const bad of ['NULL, NULL', `'${a}', '${source}'`]) {
    await assert.rejects(pg.db.exec(`INSERT INTO playlist_tracks (playlist_id, track_id, source_id, position, added_at) VALUES ('p9', ${bad}, 3, 6)`), /playlist_tracks_one_source/);
  }
  await assert.rejects(pg.db.exec("INSERT INTO liked_sources (user_id, source_id, added_at) VALUES (1, 'nope', 0)"), /foreign key/);

  // Its song goes: so do its entries. Editorial playlists still sync.
  await pg.connectTo('owner');
  await pg.db.query('DELETE FROM songs WHERE id = (SELECT song_id FROM song_sources WHERE id = $1)', [source]);
  assert.deepEqual((await catalog.playlist('p9', [])).tracks.map((x) => x.id), [a, b]);
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM liked_sources'), 0);
  await seed(pg, full);
  await pg.connectTo('owner');
});

test('a generated file that lost a table’s rows does not wipe the lyrics', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  const before = await count(pg, 'SELECT COUNT(*) AS n FROM song_sections');
  const broken = editedCatalog('broken', (db) => db.prepare('DELETE FROM song_sections').run());
  const r = await seed(pg, broken);
  assert.equal(r.synced.deleted, 0);
  assert.equal(await count(pg, 'SELECT COUNT(*) AS n FROM song_sections'), before);
});

test('slide backgrounds on an existing database: setlists gain slide_style, and the app role saves one', { skip: SKIP }, async () => {
  const pg = await newDatabase();
  await seed(pg, full);
  await pg.connectTo('owner');
  await pg.db.exec('ALTER TABLE setlists DROP COLUMN slide_style');
  await pg.db.exec(SCHEMA);
  await pg.db.exec(SCHEMA);
  assert.equal(await count(pg, "SELECT COUNT(*) AS n FROM information_schema.columns WHERE table_name = 'setlists' AND column_name = 'slide_style'"), 1);
  await pg.connectTo('app');
  const store = pgStore(pg);
  await store.run("INSERT INTO orgs (id, name, default_language, created_by, created_at) VALUES ('bg-org', 'Background Chapel', 'en', 1, 1)");
  await store.run("INSERT INTO setlists (id, org_id, name, service_date, slide_style, created_by, updated_at) VALUES ('bg-set', 'bg-org', 'Sunday', NULL, ?, NULL, 1)", ['{"bg":"candle","dim":"strong"}']);
  assert.equal((await store.get("SELECT slide_style FROM setlists WHERE id = 'bg-set'")).slide_style, '{"bg":"candle","dim":"strong"}');
  // A deploy leaves it alone.
  await seed(pg, full);
  await pg.connectTo('owner');
  assert.equal((await rows(pg, "SELECT slide_style FROM setlists WHERE id = 'bg-set'"))[0].slide_style, '{"bg":"candle","dim":"strong"}');
});

test('CI runs these tests instead of skipping them', { skip: !process.env.CI && 'not in CI' }, () => {
  assert.ok(PGlite, 'npm ci installs PGlite');
});

test('production code never imports PGlite', () => {
  const offenders = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(m?js)$/.test(e.name) && /pglite/i.test(fs.readFileSync(p, 'utf8'))) offenders.push(path.relative(ROOT, p));
    }
  };
  for (const d of ['server', 'scripts', 'api', 'public']) walk(path.join(ROOT, d));
  if (/pglite/i.test(fs.readFileSync(path.join(ROOT, 'middleware.js'), 'utf8'))) offenders.push('middleware.js');
  assert.deepEqual(offenders, []);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  assert.ok(!pkg.dependencies?.['@electric-sql/pglite'] && /^\d+\.\d+\.\d+$/.test(pkg.devDependencies['@electric-sql/pglite']), 'a dev dependency at an exact version');
  // Vercel builds hold the database credentials: they install production dependencies only, exactly as locked.
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.equal(vercel.installCommand, 'npm ci --omit=dev');
});
