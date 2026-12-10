import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name  TEXT NOT NULL,
  password_hash TEXT,
  language      TEXT NOT NULL DEFAULT 'en',  -- song language (en or ne): which songs get recommended; the UI is English only
  is_simulated  INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  demo_role  TEXT, -- the church demo's "Viewing as" role, for this session only (spec 5.7)
  admin_verified_at INTEGER -- when a catalog admin last re-entered their password here (server/admin.js admin mode)
);
CREATE INDEX IF NOT EXISTS sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS artists (
  id     TEXT PRIMARY KEY,
  name   TEXT NOT NULL,
  genre  TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  bio    TEXT NOT NULL DEFAULT '',
  image  TEXT NOT NULL,
  color  TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS albums (
  id        TEXT PRIMARY KEY,
  artist_id TEXT NOT NULL REFERENCES artists(id),
  title     TEXT NOT NULL,
  year      INTEGER NOT NULL,
  type      TEXT NOT NULL DEFAULT 'album',
  cover     TEXT NOT NULL,
  color     TEXT NOT NULL,
  released_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tracks (
  id            TEXT PRIMARY KEY,
  album_id      TEXT NOT NULL REFERENCES albums(id),
  artist_id     TEXT NOT NULL REFERENCES artists(id),
  title         TEXT NOT NULL,
  track_no      INTEGER NOT NULL,
  duration_ms   INTEGER NOT NULL,
  genre         TEXT NOT NULL,
  language      TEXT NOT NULL DEFAULT 'en',  -- language the song is sung in (ISO 639-1)
  -- one row per encoded file lives in track_files; these are analysis results
  loudness_lufs REAL NOT NULL,
  peak_db       REAL NOT NULL,
  tempo         REAL NOT NULL,
  key           INTEGER NOT NULL,
  mode          INTEGER NOT NULL,
  energy        REAL NOT NULL,
  valence       REAL NOT NULL,
  danceability  REAL NOT NULL,
  acousticness  REAL NOT NULL,
  instrumentalness REAL NOT NULL
);
CREATE INDEX IF NOT EXISTS tracks_album ON tracks(album_id, track_no);
CREATE INDEX IF NOT EXISTS tracks_artist ON tracks(artist_id);

CREATE TABLE IF NOT EXISTS track_files (
  track_id    TEXT NOT NULL REFERENCES tracks(id),
  quality     TEXT NOT NULL,          -- 'low' | 'high'
  file        TEXT NOT NULL,          -- path under data/media
  mime        TEXT NOT NULL,
  bytes       INTEGER NOT NULL,
  sample_rate INTEGER NOT NULL,
  bitrate_kbps INTEGER NOT NULL,
  header_bytes INTEGER NOT NULL,
  PRIMARY KEY (track_id, quality)
);

CREATE TABLE IF NOT EXISTS playlists (
  id          TEXT PRIMARY KEY,
  owner_id    INTEGER REFERENCES users(id) ON DELETE CASCADE,  -- NULL = editorial
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  color       TEXT NOT NULL DEFAULT '#5b4bdb',
  is_public   INTEGER NOT NULL DEFAULT 1,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS playlists_owner ON playlists(owner_id);

-- Positions are not declared unique here: SQLite checks uniqueness row by row
-- during an UPDATE, which would reject reorders. Transactions run one at a
-- time on SQLite (store.js), so two edits cannot pick the same position.
-- An entry is a native track or a song's YouTube video (source_id), exactly one
-- of them. A video that stops being available keeps its entry, which is not shown.
CREATE TABLE IF NOT EXISTS playlist_tracks (
  id          INTEGER PRIMARY KEY,
  playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
  track_id    TEXT REFERENCES tracks(id),
  source_id   TEXT REFERENCES song_sources(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL,
  added_at    INTEGER NOT NULL,
  CHECK ((track_id IS NULL) <> (source_id IS NULL))
);
CREATE INDEX IF NOT EXISTS playlist_tracks_pos ON playlist_tracks(playlist_id, position);

CREATE TABLE IF NOT EXISTS liked_tracks (
  user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id TEXT NOT NULL REFERENCES tracks(id),
  added_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, track_id)
);

-- YouTube videos in Liked Songs (native tracks are in liked_tracks).
CREATE TABLE IF NOT EXISTS liked_sources (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES song_sources(id) ON DELETE CASCADE,
  added_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, source_id)
);
CREATE INDEX IF NOT EXISTS liked_sources_source ON liked_sources(source_id);

CREATE TABLE IF NOT EXISTS followed_artists (
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  artist_id TEXT NOT NULL REFERENCES artists(id),
  added_at  INTEGER NOT NULL,
  PRIMARY KEY (user_id, artist_id)
);

-- Raw client events (the "event delivery" firehose).
CREATE TABLE IF NOT EXISTS events (
  id          INTEGER PRIMARY KEY,
  user_id     INTEGER NOT NULL,
  device_id   TEXT NOT NULL,
  type        TEXT NOT NULL,
  track_id    TEXT,
  ms_played   INTEGER,
  position_ms INTEGER,
  reason      TEXT,
  context_uri TEXT,
  client_ts   INTEGER,
  server_ts   INTEGER NOT NULL,
  payload     TEXT
);
CREATE INDEX IF NOT EXISTS events_user_ts ON events(user_id, server_ts);
CREATE INDEX IF NOT EXISTS events_type ON events(type, id);

-- Derived: a "stream" is a play of 30 seconds or more.
CREATE TABLE IF NOT EXISTS streams (
  id        INTEGER PRIMARY KEY,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  track_id  TEXT NOT NULL REFERENCES tracks(id),
  ms_played INTEGER NOT NULL,
  context_uri TEXT,
  ended_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS streams_user ON streams(user_id, ended_at);
CREATE INDEX IF NOT EXISTS streams_track ON streams(track_id, ended_at);

-- Personalized playlists are snapshotted per period (week/day) so they stay stable.
CREATE TABLE IF NOT EXISTS generated_playlists (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  period     TEXT NOT NULL,
  title      TEXT NOT NULL,
  description TEXT NOT NULL,
  track_ids  TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, kind, period)
);

-- Search documents (tracks, artists, albums, public playlists). Ranking is done
-- in the app (catalog.js), so the same code works on SQLite and Postgres.
-- folded = searchText(title, subtitle) (util.js); '' until it is filled in.
CREATE TABLE IF NOT EXISTS search_index (
  kind     TEXT NOT NULL,
  ref_id   TEXT NOT NULL,
  title    TEXT NOT NULL,
  subtitle TEXT NOT NULL DEFAULT '',
  folded   TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (kind, ref_id)
);

-- Fixed-window rate limits (auth.js), shared by every server process.
CREATE TABLE IF NOT EXISTS rate_limits (
  key          TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  hits         INTEGER NOT NULL
);

-- Who did what to a church's data (audit.js). No foreign keys: rows outlive
-- the users and orgs they mention (account deletion, Phase 5, will anonymize them).
CREATE TABLE IF NOT EXISTS audit_log (
  id          TEXT PRIMARY KEY,
  org_id      TEXT,
  user_id     INTEGER,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  details     TEXT,
  created_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_log_org ON audit_log(org_id, created_at);

-- Songs: what is sung (title, lyrics), separate from the recordings that play
-- it (song_sources). org_id NULL = global catalog; otherwise private to that
-- church (orgs arrive in Phase 5, so org_id has no foreign key; checked in code).
CREATE TABLE IF NOT EXISTS songs (
  id            TEXT PRIMARY KEY,
  title         TEXT NOT NULL,
  artist        TEXT NOT NULL,
  language      TEXT NOT NULL,
  ccli_number   TEXT,
  public_domain INTEGER NOT NULL DEFAULT 0,
  org_id        TEXT,
  created_by    INTEGER,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  -- Credits shown under a hymn (server/attribution.js), all optional; set by the hymnal importer.
  hymnal_source       TEXT,  -- the book it comes from, e.g. "Nepali Christiya Bhajan"
  hymn_number         TEXT,  -- its number as printed in that book's index
  category            TEXT,  -- bhajan, korus or scripture
  lyricist            TEXT,
  translator          TEXT,
  copyright_status    TEXT CHECK (copyright_status IN ('public_domain', 'committee_attributed', 'licensed', 'restricted', 'pending_permission')),
  copyright_holder    TEXT,
  scripture_reference TEXT   -- e.g. "Matt. 6:9-13" or "मत्ती ६:९-१३"
);
CREATE INDEX IF NOT EXISTS songs_org ON songs(org_id);
CREATE INDEX IF NOT EXISTS songs_language ON songs(language);

-- Other titles, transliterations and translations a song is searched by.
CREATE TABLE IF NOT EXISTS song_aliases (
  song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  alias   TEXT NOT NULL,
  folded  TEXT NOT NULL,
  PRIMARY KEY (song_id, folded)
);

-- Theme and season tags, from the closed list in songs.js.
CREATE TABLE IF NOT EXISTS song_themes (
  song_id TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  theme   TEXT NOT NULL,
  PRIMARY KEY (song_id, theme)
);
CREATE INDEX IF NOT EXISTS song_themes_theme ON song_themes(theme);

-- How to play a song: a native track or a YouTube video, exactly one of them.
CREATE TABLE IF NOT EXISTS song_sources (
  id               TEXT PRIMARY KEY,
  song_id          TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  source           TEXT NOT NULL CHECK (source IN ('ainos', 'youtube')),
  track_id         TEXT REFERENCES tracks(id),
  youtube_video_id TEXT,
  kind             TEXT,
  available        INTEGER NOT NULL DEFAULT 1,
  last_checked_at  INTEGER,
  CHECK ((source = 'ainos' AND track_id IS NOT NULL AND youtube_video_id IS NULL) OR (source = 'youtube' AND youtube_video_id IS NOT NULL AND track_id IS NULL))
);
CREATE INDEX IF NOT EXISTS song_sources_song ON song_sources(song_id);
CREATE INDEX IF NOT EXISTS song_sources_track ON song_sources(track_id);
CREATE UNIQUE INDEX IF NOT EXISTS song_sources_youtube ON song_sources(youtube_video_id);

-- Lyrics, once per section per language; lines are newline-separated.
-- folded = searchText(lines) for lyric search. Church-pasted lyrics carry
-- their org_id. UNIQUE treats NULLs as distinct, so global rows get their own
-- partial unique index.
CREATE TABLE IF NOT EXISTS song_sections (
  id       TEXT PRIMARY KEY,
  song_id  TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  language TEXT NOT NULL,
  label    TEXT NOT NULL,
  lines    TEXT NOT NULL,
  folded   TEXT NOT NULL DEFAULT '',
  org_id   TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS song_sections_org ON song_sections(song_id, language, label, org_id);
CREATE UNIQUE INDEX IF NOT EXISTS song_sections_global ON song_sections(song_id, language, label) WHERE org_id IS NULL;

-- The order sections are sung in, e.g. ["V1","C","V2","C"] (JSON).
CREATE TABLE IF NOT EXISTS song_arrangements (
  id            TEXT PRIMARY KEY,
  song_id       TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  org_id        TEXT,
  name          TEXT NOT NULL,
  section_order TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS song_arrangements_song ON song_arrangements(song_id);

-- Scripture a song draws on, as USFM references (ROM.12.1); section_label
-- NULL = the whole song. Only references are stored, never verse text.
CREATE TABLE IF NOT EXISTS song_scripture (
  song_id       TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  section_label TEXT,
  usfm_ref      TEXT NOT NULL,
  position      INTEGER NOT NULL,
  PRIMARY KEY (song_id, usfm_ref)
);

-- Per-user settings as key/value pairs (e.g. bible_version), so new settings
-- need no new users column.
CREATE TABLE IF NOT EXISTS user_settings (
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key        TEXT NOT NULL,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (user_id, key)
);

-- [3] YouTube video data (official worship videos). YouTube's terms: refresh or
-- delete within 30 days (fetched_at).
CREATE TABLE IF NOT EXISTS youtube_video_cache (
  video_id         TEXT PRIMARY KEY,
  channel_id       TEXT,
  title            TEXT,
  channel_title    TEXT,
  thumbnail_url    TEXT,
  duration_ms      INTEGER,
  embeddable       INTEGER,
  default_language TEXT,
  fetched_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS youtube_video_cache_fetched ON youtube_video_cache(fetched_at);

-- [3] Live YouTube searches already made (spec 3.3 path B), by folded query and
-- language. results: JSON list of video ids; an empty list means "nothing
-- found", so a query goes to YouTube at most once a week. Deleted within 30 days.
CREATE TABLE IF NOT EXISTS search_cache (
  query_folded TEXT NOT NULL,
  language     TEXT NOT NULL,
  results      TEXT NOT NULL,
  fetched_at   INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS search_cache_query ON search_cache(query_folded, language);
CREATE INDEX IF NOT EXISTS search_cache_fetched ON search_cache(fetched_at);

-- [4] Time-synced lyrics for ONE recording (song_sources row). timings: JSON
-- [{ label, line, ms }]. org_id set = a church's private timings.
CREATE TABLE IF NOT EXISTS lyric_timings (
  id             TEXT PRIMARY KEY,
  source_id      TEXT NOT NULL REFERENCES song_sources(id) ON DELETE CASCADE,
  language       TEXT NOT NULL,
  arrangement_id TEXT,
  offset_ms      INTEGER NOT NULL DEFAULT 0,
  timings        TEXT NOT NULL,
  created_by     INTEGER,
  org_id         TEXT,
  updated_at     INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lyric_timings_source ON lyric_timings(source_id);

-- [5] Churches and their members (roles: admin, leader, operator, member).
CREATE TABLE IF NOT EXISTS orgs (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  default_language TEXT NOT NULL,
  bible_version_id INTEGER,
  hymnal_id        TEXT,  -- the numbered hymnal this church projects from (hymnals)
  created_by       INTEGER NOT NULL,
  created_at       INTEGER NOT NULL
);
-- Numbered hymnals, e.g. a Nepali church hymnal (spec 5.8). A hymnal is shown
-- only once permission_note records the publisher's permission. org_id NULL
-- means every church may use it; otherwise only that church.
CREATE TABLE IF NOT EXISTS hymnals (
  id              TEXT PRIMARY KEY,
  name            TEXT NOT NULL,
  language        TEXT NOT NULL,
  permission_note TEXT,
  permission_at   INTEGER,
  credit          TEXT,  -- the attribution shown with its hymns (who holds the words; spec 5.8)
  license         TEXT,  -- e.g. "CC BY-NC-ND 4.0"
  license_url     TEXT,  -- https link to the license
  org_id          TEXT REFERENCES orgs(id) ON DELETE CASCADE,
  created_by      INTEGER,
  created_at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS hymnal_entries (
  hymnal_id TEXT NOT NULL REFERENCES hymnals(id) ON DELETE CASCADE,
  number    INTEGER NOT NULL CHECK (number > 0),
  song_id   TEXT NOT NULL REFERENCES songs(id) ON DELETE CASCADE,
  PRIMARY KEY (hymnal_id, number)
);
CREATE INDEX IF NOT EXISTS hymnal_entries_song ON hymnal_entries(song_id);
CREATE TABLE IF NOT EXISTS org_members (
  org_id    TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role      TEXT NOT NULL CHECK (role IN ('admin', 'leader', 'operator', 'member')),
  joined_at INTEGER NOT NULL,
  PRIMARY KEY (org_id, user_id)
);
CREATE INDEX IF NOT EXISTS org_members_user ON org_members(user_id);

-- [5] Invite links (spec 5.3). Only the token's SHA-256 is stored; the link is
-- shown once, to the admin who made it.
CREATE TABLE IF NOT EXISTS org_invites (
  id         TEXT PRIMARY KEY,
  org_id     TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  role       TEXT NOT NULL CHECK (role IN ('admin', 'leader', 'operator', 'member')),
  token_hash TEXT NOT NULL UNIQUE,
  created_by INTEGER,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  max_uses   INTEGER NOT NULL,
  uses       INTEGER NOT NULL DEFAULT 0,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS org_invites_org ON org_invites(org_id);

-- [5] Sunday setlists. Items are replaced as a whole list, so (setlist_id,
-- position) needs no deferred constraint.
CREATE TABLE IF NOT EXISTS setlists (
  id           TEXT PRIMARY KEY,
  org_id       TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  service_date TEXT,
  slide_style  TEXT,  -- the slides' background as JSON { bg, dim } (public/js/backgrounds.js); NULL = plain black
  created_by   INTEGER,
  updated_at   INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS setlists_org ON setlists(org_id, service_date);
CREATE TABLE IF NOT EXISTS setlist_items (
  id             TEXT PRIMARY KEY,
  setlist_id     TEXT NOT NULL REFERENCES setlists(id) ON DELETE CASCADE,
  position       INTEGER NOT NULL,
  kind           TEXT NOT NULL CHECK (kind IN ('song', 'scripture', 'text', 'blank')),
  song_id        TEXT,
  arrangement_id TEXT,
  source_id      TEXT,
  usfm_ref       TEXT,
  text           TEXT,
  script         TEXT CHECK (script IN ('devanagari', 'roman', 'both')),  -- a Nepali song's words: Devanagari, Roman letters or both; NULL = as written
  UNIQUE (setlist_id, position)
);
`;

// Language tags for the artists of the original (pre-language) seed catalog,
// used once to upgrade databases created before songs had a language.
// Songs are English or Nepali only now, so Ossa is the one Nepali artist.
const LEGACY_ARTIST_LANGUAGES = {
  'Lumen Drift': 'en', 'Juniper Lane': 'en', 'Neon Harbor': 'en',
  'Copper Fox': 'en', 'Ossa': 'ne', 'Velvet Static': 'en', 'Kite Theory': 'en', 'Polar Bloom': 'en',
};

const columns = (db, table) => db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);

/** Bring databases created by older versions up to the current schema. */
function migrate(db) {
  const users = columns(db, 'users');
  if (!users.includes('language')) db.exec("ALTER TABLE users ADD COLUMN language TEXT NOT NULL DEFAULT 'en'");
  // There is a single plan now; the old free/premium column is gone.
  if (users.includes('plan')) db.exec('ALTER TABLE users DROP COLUMN plan');

  if (!columns(db, 'artists').includes('language')) {
    db.exec("ALTER TABLE artists ADD COLUMN language TEXT NOT NULL DEFAULT 'en'");
    const set = db.prepare('UPDATE artists SET language = ? WHERE name = ?');
    for (const [name, lang] of Object.entries(LEGACY_ARTIST_LANGUAGES)) set.run(lang, name);
  }
  if (!columns(db, 'tracks').includes('language')) {
    db.exec("ALTER TABLE tracks ADD COLUMN language TEXT NOT NULL DEFAULT 'en'");
    db.exec('UPDATE tracks SET language = (SELECT a.language FROM artists a WHERE a.id = tracks.artist_id)');
  }
  db.exec('CREATE INDEX IF NOT EXISTS tracks_language ON tracks(language)');

  // Search used to live in an FTS5 table; move its rows into search_index.
  const hasFts = db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'search_fts'").get();
  if (hasFts) {
    db.exec("INSERT OR IGNORE INTO search_index (kind, ref_id, title, subtitle) SELECT kind, ref_id, title, COALESCE(subtitle, '') FROM search_fts");
    db.exec('DROP TABLE search_fts');
  }
  if (!columns(db, 'sessions').includes('demo_role')) db.exec('ALTER TABLE sessions ADD COLUMN demo_role TEXT');
  if (!columns(db, 'sessions').includes('admin_verified_at')) db.exec('ALTER TABLE sessions ADD COLUMN admin_verified_at INTEGER');

  // The app fills in folded for these rows when it starts (Catalog.foldMissing).
  if (!columns(db, 'search_index').includes('folded')) db.exec("ALTER TABLE search_index ADD COLUMN folded TEXT NOT NULL DEFAULT ''");

  if (!columns(db, 'orgs').includes('hymnal_id')) db.exec('ALTER TABLE orgs ADD COLUMN hymnal_id TEXT');
  for (const c of ['credit', 'license', 'license_url']) if (!columns(db, 'hymnals').includes(c)) db.exec(`ALTER TABLE hymnals ADD COLUMN ${c} TEXT`);
  // A hymn's credits (server/attribution.js). Older rows keep NULLs and get their defaults when read.
  const songCols = columns(db, 'songs');
  for (const c of ['hymnal_source', 'hymn_number', 'category', 'lyricist', 'translator', 'copyright_holder', 'scripture_reference']) if (!songCols.includes(c)) db.exec(`ALTER TABLE songs ADD COLUMN ${c} TEXT`);
  if (!songCols.includes('copyright_status')) db.exec("ALTER TABLE songs ADD COLUMN copyright_status TEXT CHECK (copyright_status IN ('public_domain', 'committee_attributed', 'licensed', 'restricted', 'pending_permission'))");
  // pending_permission (admin-only until cleared) joined the statuses. SQLite can't change a
  // column's CHECK, so the column is made again with the new one and its values copied over.
  const songsSql = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'songs'").get().sql;
  if (!songsSql.includes('pending_permission')) {
    tx(db, () => db.exec(`
      ALTER TABLE songs ADD COLUMN copyright_status_v2 TEXT CHECK (copyright_status_v2 IN ('public_domain', 'committee_attributed', 'licensed', 'restricted', 'pending_permission'));
      UPDATE songs SET copyright_status_v2 = copyright_status;
      ALTER TABLE songs DROP COLUMN copyright_status;
      ALTER TABLE songs RENAME COLUMN copyright_status_v2 TO copyright_status;`));
  }
  if (!columns(db, 'setlists').includes('slide_style')) db.exec('ALTER TABLE setlists ADD COLUMN slide_style TEXT');
  if (!columns(db, 'setlist_items').includes('script'))db.exec("ALTER TABLE setlist_items ADD COLUMN script TEXT CHECK (script IN ('devanagari', 'roman', 'both'))");
  // Playlists hold YouTube videos too. track_id was NOT NULL, so the table is
  // made again (SQLite can't drop that); entries keep their ids and positions.
  if (!columns(db, 'playlist_tracks').includes('source_id')) {
    tx(db, () => db.exec(`
      CREATE TABLE playlist_tracks_new (
        id          INTEGER PRIMARY KEY,
        playlist_id TEXT NOT NULL REFERENCES playlists(id) ON DELETE CASCADE,
        track_id    TEXT REFERENCES tracks(id),
        source_id   TEXT REFERENCES song_sources(id) ON DELETE CASCADE,
        position    INTEGER NOT NULL,
        added_at    INTEGER NOT NULL,
        CHECK ((track_id IS NULL) <> (source_id IS NULL))
      );
      INSERT INTO playlist_tracks_new (id, playlist_id, track_id, position, added_at) SELECT id, playlist_id, track_id, position, added_at FROM playlist_tracks;
      DROP TABLE playlist_tracks;
      ALTER TABLE playlist_tracks_new RENAME TO playlist_tracks;
      CREATE INDEX playlist_tracks_pos ON playlist_tracks(playlist_id, position);`));
  }
  db.exec('CREATE INDEX IF NOT EXISTS playlist_tracks_source ON playlist_tracks(source_id)');
  migrateSongLanguages(db);
}

/**
 * Songs come in English or Nepali only (server/languages.js). Listeners and
 * churches set to another language move to English; catalog artists and
 * tracks in another language become English; global songs in another
 * language stop playing (their sources are marked unavailable, which an admin
 * can undo). A church's own songs are left as they are. Same as schema.pg.sql.
 */
function migrateSongLanguages(db) {
  const keep = "('en', 'ne')";
  db.exec(`UPDATE users SET language = 'en' WHERE language NOT IN ${keep}`);
  db.exec(`UPDATE orgs SET default_language = 'en' WHERE default_language NOT IN ${keep}`);
  db.exec(`UPDATE artists SET language = 'en' WHERE language NOT IN ${keep}`);
  db.exec(`UPDATE tracks SET language = 'en' WHERE language NOT IN ${keep}`);
  db.exec(`UPDATE song_sources SET available = 0 WHERE available = 1 AND song_id IN (SELECT id FROM songs WHERE org_id IS NULL AND language NOT IN ${keep})`);
}

export function openDb(file) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  db.exec(SCHEMA);
  migrate(db);
  return db;
}

/** Run fn inside a transaction; rolls back on throw. */
export function tx(db, fn) {
  db.exec('BEGIN');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
