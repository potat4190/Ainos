import http from 'node:http';
import net from 'node:net';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sqliteStore, postgresStore, inList } from './store.js';
import { Router, HttpError, sendJson, readJson, serveFile, serveRange, safeJoin } from './http.js';
import {
  hashPassword, verifyPassword, verifyNothing, needsRehash, validateCredentials, createSession, destroySession, purgeExpiredSessions, sessionCookie, clearCookie,
  userFromRequest, liveSessions, rateLimiter, rateLimit, rateLimitAllows, purgeRateLimits, signMediaPath, verifyMediaSignature,
} from './auth.js';
import { assertGoodPassword } from './password-policy.js';
import { Catalog, videoSourceId } from './catalog.js';
import { Recommender } from './recommend.js';
import { EventPipeline, STREAM_THRESHOLD_MS } from './events.js';
import { ConnectHub } from './connect.js';
import { normalizationGainDb } from './loudness.js';
import { resetDemo, isDemo, noDemo, limitKey, DEMO_USERNAMES, DEMO_PLACEHOLDERS, DEMO_SESSION_TTL_MS } from './demo.js';
import { randomId, toUri, searchText } from './util.js';
import { createScripture, DEFAULT_VERSIONS } from './scripture.js';
import { referenceName } from '../public/js/bible-ref.js';
import { FALLBACK_SOURCE } from './scripture-fallback.js';
import { createYouTube } from './youtube.js';
import { createLiveSearch } from './live-search.js';
import { createSearch } from './search.js';
import { WORSHIP_CHANNELS } from '../scripts/worship-channels.js';
import { parseAdminIds, assertAdmin, isAdmin, adminModeUntil } from './admin.js';
import { audit } from './audit.js';
import { memberOrgIds, lockUser } from './orgs.js';
import { songOpen } from './hymnals.js';
import { songAttribution } from './attribution.js';
import { int, usfmRef } from './validate.js';
import { SECTION_LABEL } from './songs.js';
import { register as registerListenerRoutes, songLyrics, langParam } from './listener-routes.js';
import { register as registerChurchRoutes } from './church-routes.js';
import { register as registerChurchSongRoutes } from './church-songs.js';
import { register as registerHymnalRoutes } from './hymnal-routes.js';
import { register as registerAccountRoutes } from './account-routes.js';
import { SONG_LANGUAGES, songLanguage, UI_LANGUAGE } from './languages.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const QUALITIES = ['low', 'high'];
// Song languages (English and Nepali); the interface itself is English only.
export { SONG_LANGUAGES as LANGUAGES } from './languages.js';
const TARGET_LUFS = -14;

// YouTube (Phase 3): the IFrame Player API script and its embed (www.youtube.com),
// and video thumbnails (i.ytimg.com). Keep in sync with vercel.json.
export const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: https://i.ytimg.com; media-src 'self' blob:; style-src 'self'; script-src 'self' https://www.youtube.com; frame-src https://www.youtube.com; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

/**
 * Build the app. Data lives in SQLite under dataDir by default, or in Postgres
 * when databaseUrl (or the DATABASE_URL env var) is set.
 */
export async function createApp({
  dataDir = path.join(ROOT, 'data'),
  databaseUrl = process.env.DATABASE_URL,
  secret = process.env.AINOS_SECRET,
  previousSecret = process.env.AINOS_SECRET_PREVIOUS, // accepted for media URLs during a rotation
  publicDir = path.join(ROOT, 'public'),
  docsDir = path.join(ROOT, 'docs'),
  eventLogDir = databaseUrl ? null : path.join(dataDir, 'events'),
  trustProxy = !!process.env.VERCEL,
  log = console.log,
  authAttemptsPerMinute = 10,
  demoSignInsPerMinute = 6,
  adminUserIds = process.env.ADMIN_USER_IDS,
  scripture = createScripture({ log }),
  scriptureDailyBudget = Number(process.env.SCRIPTURE_DAILY_BUDGET) || 20_000, // YouVersion requests a day, all listeners
  youtube = createYouTube({ log }),
  youtubeDailySearchCap = Number(process.env.YOUTUBE_DAILY_SEARCH_CAP) || 80, // live YouTube searches a day, all listeners (YouTube allows about 100)
  verifiedChannels = WORSHIP_CHANNELS.filter((c) => c.verified).map((c) => c.name), // their videos are taken first by a live search
} = {}) {
  const adminIds = parseAdminIds(adminUserIds);
  let store;
  if (databaseUrl) {
    store = await postgresStore(databaseUrl);
  } else {
    const dbFile = path.join(dataDir, 'ainos.db');
    if (!fs.existsSync(dbFile)) throw new Error(`No catalog at ${dbFile}. Run "npm run setup" first.`);
    store = sqliteStore(dbFile);
  }
  if (!secret) secret = fs.readFileSync(path.join(dataDir, 'secret.key'), 'utf8').trim();

  const catalog = new Catalog(store);
  const songSearch = createSearch({ store, catalog });
  const recommender = new Recommender(store);
  const events = new EventPipeline(store, eventLogDir, { onStreams: (n) => recommender.noteNewStreams(n) });
  const hub = new ConnectHub();
  const loginLimiter = rateLimiter(store, { name: 'auth', limit: authAttemptsPerMinute, windowMs: 60_000 });
  // Each demo sign-in rewrites the demo account, so it is limited per visitor
  // and, so a crowd of addresses cannot keep it busy, overall.
  const demoLimiter = rateLimiter(store, { name: 'demo', limit: demoSignInsPerMinute, windowMs: 60_000 });
  const demoLimiterAll = rateLimiter(store, { name: 'demo-all', limit: demoSignInsPerMinute * 10, windowMs: 60_000 });
  const metrics = { started_at: Date.now(), requests: 0, media_range_requests: 0, media_full_requests: 0, media_bytes_requested: 0 };

  // Housekeeping: expired sessions, old mix snapshots and old rate-limit windows
  // are never read again; search rows and lyrics written by older versions get folded text.
  const housekeeping = () => Promise.all([purgeExpiredSessions(store), recommender.pruneSnapshots(), purgeRateLimits(store), catalog.foldMissing(), songSearch.foldSections()])
    .catch((err) => log('[housekeeping]', err.message));
  housekeeping();
  const housekeepingTimer = setInterval(housekeeping, 6 * 3600 * 1000);
  housekeepingTimer.unref?.();
  // A session may end on another server (logged out everywhere, a new password):
  // its open streams are closed here within a minute.
  const streamTimer = setInterval(() => hub.dropEnded((tokens) => liveSessions(store, tokens)).catch((err) => log('[connect]', err.message)), 60_000);
  streamTimer.unref?.();

  const clientIp = (req) => clientAddress(req, { trustProxy });
  const liveSearch = createLiveSearch({ store, youtube, dailyCap: youtubeDailySearchCap, verifiedChannels, clientIp, log });

  const r = new Router();
  const auth = (handler) => async (ctx) => {
    const user = await userFromRequest(store, ctx.req);
    if (!user) throw new HttpError(401, 'Not logged in', 'unauthorized');
    ctx.user = user;
    return handler(ctx);
  };

  // ---------------- auth ----------------
  r.post('/api/auth/signup', async ({ req, res }) => {
    if (!(await loginLimiter(clientIp(req)))) throw new HttpError(429, 'Too many attempts, wait a minute', 'rate_limited');
    const { username, password, display_name, language } = await readJson(req);
    validateCredentials(username, password);
    assertGoodPassword(password, { username });
    const taken = () => new HttpError(409, 'That username is taken', 'username_taken');
    // The demo accounts may not exist yet in a database (they are created on
    // first use); nobody else may claim their names.
    if (DEMO_USERNAMES.includes(username.toLowerCase()) || DEMO_PLACEHOLDERS.some((p) => p.username === username.toLowerCase())) throw taken();
    if (await store.get('SELECT 1 AS x FROM users WHERE lower(username) = lower(?)', [username])) throw taken();
    const name = (typeof display_name === 'string' && display_name.trim().slice(0, 40)) || username;
    const lang = songLanguage(language);
    let row;
    try {
      row = await store.get('INSERT INTO users (username, display_name, password_hash, language, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id',
        [username, name, await hashPassword(password), lang, Date.now()]);
    } catch (err) {
      if (/unique/i.test(err.message)) throw taken(); // two signups for one name at the same moment
      throw err;
    }
    const token = await createSession(store, Number(row.id));
    sendJson(res, 201, { ok: true }, { 'Set-Cookie': sessionCookie(token, { secure: isSecure(req, { trustProxy }) }) });
  });

  r.post('/api/auth/login', async ({ req, res }) => {
    if (!(await loginLimiter(clientIp(req)))) throw new HttpError(429, 'Too many attempts, wait a minute', 'rate_limited');
    const { username, password } = await readJson(req);
    const wrong = () => new HttpError(401, 'Wrong username or password', 'bad_credentials');
    if (typeof username !== 'string' || username.length > 64 || typeof password !== 'string' || password.length > 200) throw wrong();
    // Besides the per-address limit: 10 wrong passwords in 15 minutes lock that
    // account's sign-in for the rest of the window, from any address. Only
    // failures count, so its owner signing in often is never locked out.
    const failures = `login:${username.toLowerCase()}:failed`;
    const failureLimit = { limit: 10, windowSec: 900, message: 'Too many wrong passwords for this account, try again in a few minutes' };
    if (!(await rateLimitAllows(store, failures, failureLimit))) await rateLimit(store, failures, failureLimit);
    const row = await store.get('SELECT id, password_hash FROM users WHERE lower(username) = lower(?) AND is_simulated = 0', [username]);
    // An unknown name costs the same hashing time, so timing doesn't tell which names exist.
    if (!(row ? await verifyPassword(password, row.password_hash) : await verifyNothing(password))) {
      await rateLimit(store, failures, failureLimit);
      throw wrong();
    }
    // A hash made at an older, lower cost is replaced at today's (auth.js needsRehash).
    const rehash = needsRehash(row.password_hash) ? await hashPassword(password) : null;
    // Under a lock: a password changed (which ends every session) while this one was being checked lets nobody in.
    const token = await store.tx(async (t) => {
      await lockUser(t, row.id);
      const now = await t.get('SELECT password_hash FROM users WHERE id = ?', [row.id]);
      if (now?.password_hash !== row.password_hash) throw wrong();
      if (rehash) await t.run('UPDATE users SET password_hash = ? WHERE id = ? AND password_hash = ?', [rehash, row.id, row.password_hash]);
      return createSession(t, row.id);
    });
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, { secure: isSecure(req, { trustProxy }) }) });
  });

  // "Try the demo": no password on the client. Resets the shared demo account
  // to its snapshot (server/demo.js), then signs in as it.
  r.post('/api/auth/demo', async ({ req, res }) => {
    if (!(await demoLimiter(clientIp(req))) || !(await demoLimiterAll('all'))) throw new HttpError(429, 'Too many demo sign-ins, wait a minute', 'rate_limited');
    const { language } = await readJson(req);
    const userId = await resetDemo(store, { language: songLanguage(language) });
    // One day, not 30: every click makes a session for the shared account, and
    // expired ones are purged by housekeeping.
    const token = await createSession(store, userId, { ttlMs: DEMO_SESSION_TTL_MS });
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie(token, { secure: isSecure(req, { trustProxy }), maxAgeMs: DEMO_SESSION_TTL_MS }) });
  });

  r.post('/api/auth/logout', async ({ req, res }) => {
    const user = await userFromRequest(store, req);
    if (user) await destroySession(store, user.token);
    sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearCookie({ secure: isSecure(req, { trustProxy }) }) });
  });

  r.get('/api/me', auth(async ({ res, user }) => {
    sendJson(res, 200, {
      id: user.id, username: user.username, display_name: user.display_name, language: songLanguage(user.language),
      is_demo: isDemo(user), is_admin: isAdmin(user, adminIds), admin_mode_until: adminModeUntil(user, adminIds), live_search: !!youtube?.hasKey && !isDemo(user), stream_threshold_ms: STREAM_THRESHOLD_MS, bible_version: await bibleVersionOf(user.id),
    });
  }));

  r.post('/api/me/language', auth(async ({ req, res, user }) => {
    const { language } = await readJson(req);
    if (!SONG_LANGUAGES.includes(language)) throw new HttpError(400, `language must be one of: ${SONG_LANGUAGES.join(', ')}`);
    await store.run('UPDATE users SET language = ? WHERE id = ?', [language, user.id]);
    sendJson(res, 200, { ok: true, language });
  }));

  // ---------------- scripture ----------------
  // Verse text comes from YouVersion when shown (server/scripture.js); only
  // references are stored. Upstream URLs are built in scripture.js from
  // validated values, never from the client's path.
  async function bibleVersionOf(userId) {
    const row = await store.get("SELECT value FROM user_settings WHERE user_id = ? AND key = 'bible_version'", [userId]);
    return row ? Number(row.value) : null;
  }
  const versionParam = (raw) => int(raw, { name: 'version', min: 1, max: 2_147_483_647 });

  /**
   * The version to read in: ?version= (it must be one the key can use), else
   * the listener's saved one, else the approved default for their language;
   * null means the fallback.
   */
  async function readingVersion(user, query) {
    const raw = query.get('version');
    if (raw !== null && raw !== '') {
      const id = versionParam(raw);
      const status = await scripture.versionStatus(id);
      if (status === 'not_allowed') throw new HttpError(400, 'That Bible version is not available', 'invalid_input');
      return status === 'allowed' ? id : null;
    }
    const saved = await bibleVersionOf(user.id);
    if (saved && (await scripture.versionStatus(saved)) === 'allowed') return saved;
    return DEFAULT_VERSIONS[songLanguage(user.language)] ?? null;
  }

  // 60 a minute and 600 a day per listener; demo visitors share one account,
  // so theirs is per demo session (each demo sign-in is itself rate-limited).
  // Returns whether YouVersion may be called: past the app-wide daily budget,
  // Scripture keeps answering from the fallback instead of spending the key's quota.
  async function scriptureLimit(req, user) {
    const who = limitKey(user);
    await rateLimit(store, `scripture:${who}`, { limit: 60, windowSec: 60, message: 'Too many Scripture requests, try again in a minute' });
    await rateLimit(store, `scripture:${who}`, { limit: 600, windowSec: 86_400, message: 'Daily Scripture limit reached, try again tomorrow' });
    try {
      await rateLimit(store, 'scripture:all', { limit: scriptureDailyBudget, windowSec: 86_400 });
      return true;
    } catch (err) {
      if (err instanceof HttpError && err.status === 429) return false;
      throw err;
    }
  }

  r.get('/api/scripture/versions', auth(async ({ req, res, user, query }) => {
    // ?lang= lists one song language's versions; without it, English and Nepali together.
    const asked = query.get('lang');
    if (asked && !SONG_LANGUAGES.includes(asked)) throw new HttpError(400, `lang must be one of: ${SONG_LANGUAGES.join(', ')}`);
    const languages = asked ? [asked] : SONG_LANGUAGES;
    const upstream = await scriptureLimit(req, user);
    const fallback = languages.includes(FALLBACK_SOURCE.language)
      ? { abbreviation: FALLBACK_SOURCE.abbreviation, title: FALLBACK_SOURCE.title, copyright: FALLBACK_SOURCE.copyright } : null;
    const [lists, selected] = await Promise.all([Promise.all(languages.map((l) => scripture.listVersions(l))), bibleVersionOf(user.id)]);
    const seen = new Set();
    const versions = lists.flat().filter((v) => !seen.has(v.id) && seen.add(v.id));
    // A version saved before (or not offered in these languages) isn't in this list; send its name so the picker can show it.
    const selectedVersion = selected && !versions.some((v) => v.id === selected) ? await scripture.describeVersion(selected, { upstream }) : null;
    const language = asked || songLanguage(user.language);
    sendJson(res, 200, {
      language, languages, versions, default: DEFAULT_VERSIONS[language] ?? null,
      selected, selected_version: selectedVersion, fallback,
    });
  }));
  r.get('/api/scripture/votd', auth(async ({ req, res, user, query }) => {
    const upstream = await scriptureLimit(req, user);
    const versionId = await readingVersion(user, query);
    // ?tz= is the listener's IANA time zone, so the verse changes at their midnight (unknown zones count as UTC).
    sendJson(res, 200, await scripture.getVerseOfTheDay({ versionId, language: UI_LANGUAGE, timeZone: query.get('tz'), upstream }));
  }));
  r.get('/api/scripture/:ref', auth(async ({ req, res, user, params, query }) => {
    const usfm = usfmRef(params.ref);
    const upstream = await scriptureLimit(req, user);
    const versionId = await readingVersion(user, query);
    sendJson(res, 200, await scripture.getPassage({ usfm, versionId, language: UI_LANGUAGE, upstream }));
  }));

  r.put('/api/me/bible-version', auth(noDemo(async ({ req, res, user }) => {
    await scriptureLimit(req, user);
    const { version } = await readJson(req);
    if (version === null) {
      await store.run("DELETE FROM user_settings WHERE user_id = ? AND key = 'bible_version'", [user.id]);
      return sendJson(res, 200, { bible_version: null });
    }
    const id = versionParam(version);
    const status = await scripture.versionStatus(id);
    // Without a key no version is available; with one, 'unknown' means YouVersion can't be reached just now.
    if (status === 'unknown' && scripture.hasKey) throw new HttpError(503, 'Bible versions can’t be checked right now, try again in a few minutes', 'scripture_unavailable');
    if (status !== 'allowed') throw new HttpError(400, 'That Bible version is not available', 'invalid_input');
    await store.run(`INSERT INTO user_settings (user_id, key, value, updated_at) VALUES (?, 'bible_version', ?, ?)
      ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`, [user.id, String(id), Date.now()]);
    sendJson(res, 200, { bible_version: id });
  })));

  // A global song the user may see (a hymn needs its hymnal open to them), or 404.
  async function globalSong(id, user) {
    const open = songOpen('s', await memberOrgIds(store, user));
    const song = typeof id === 'string' && id.length <= 64 ? await store.get(`SELECT s.id, s.org_id FROM songs s WHERE s.id = ? AND ${open.sql}`, [id, ...open.params]) : null;
    if (!song || song.org_id !== null) throw new HttpError(404, 'Song not found');
    return song;
  }
  /** A song's references in order, grouped by section (null = the whole song) in order of first appearance. */
  async function songScripture(songId) {
    const rows = await store.all('SELECT section_label, usfm_ref FROM song_scripture WHERE song_id = ? ORDER BY position', [songId]);
    const groups = new Map();
    for (const r of rows) {
      if (!groups.has(r.section_label)) groups.set(r.section_label, []);
      groups.get(r.section_label).push({ usfm: r.usfm_ref, reference: referenceName(r.usfm_ref) });
    }
    return { song_id: songId, groups: [...groups].map(([section_label, references]) => ({ section_label, references })) };
  }
  // A song with its native recordings, plus (Phase 4) the lyrics the user may
  // see: global sections and arrangements and their own orgs', and every
  // source with its timings.
  r.get('/api/songs/:id', auth(async ({ res, user, params, query }) => {
    const song = await globalSong(params.id, user);
    const row = await store.get('SELECT id, title, artist, language, public_domain FROM songs WHERE id = ?', [song.id]);
    const ids = (await store.all("SELECT track_id FROM song_sources WHERE song_id = ? AND source = 'ainos' AND track_id IS NOT NULL ORDER BY id", [song.id])).map((r) => r.track_id);
    const lyrics = await songLyrics(store, catalog, song.id, user, langParam(query));
    const attribution = await songAttribution(store, song.id, await memberOrgIds(store, user));
    sendJson(res, 200, { ...row, public_domain: row.public_domain === 1, tracks: ids.length ? await catalog.tracksByIds(ids) : [], attribution, ...lyrics });
  }));
  r.get('/api/songs/:id/scripture', auth(async ({ res, user, params }) => {
    const song = await globalSong(params.id, user);
    sendJson(res, 200, await songScripture(song.id));
  }));
  r.put('/api/songs/:id/scripture', auth(async ({ req, res, user, params }) => {
    assertAdmin(user, adminIds);
    const song = await globalSong(params.id, user);
    const { references } = await readJson(req);
    if (!Array.isArray(references) || references.length > 20) throw new HttpError(400, 'references must be a list of at most 20', 'invalid_input');
    const refs = references.map((item, i) => {
      const { usfm, section_label: label = null } = typeof item === 'string' ? { usfm: item } : item && typeof item === 'object' ? item : {};
      if (label !== null && !(typeof label === 'string' && SECTION_LABEL.test(label))) throw new HttpError(400, `references[${i}].section_label must be a section label such as V1 or C`, 'invalid_input');
      return { usfm: usfmRef(usfm, { name: `references[${i}]` }), label };
    });
    if (new Set(refs.map((x) => x.usfm)).size !== refs.length) throw new HttpError(400, 'A reference is listed twice', 'invalid_input');
    await store.tx(async (t) => {
      const before = await t.all('SELECT usfm_ref, section_label FROM song_scripture WHERE song_id = ? ORDER BY position', [song.id]);
      await t.run('DELETE FROM song_scripture WHERE song_id = ?', [song.id]);
      for (const [i, x] of refs.entries()) {
        await t.run('INSERT INTO song_scripture (song_id, section_label, usfm_ref, position) VALUES (?, ?, ?, ?)', [song.id, x.label, x.usfm, i]);
      }
      const list = (rows) => rows.map((x) => (x.section_label ? `${x.usfm_ref}@${x.section_label}` : x.usfm_ref));
      await audit(t, { userId: user.id, action: 'song.scripture.replace', targetType: 'song', targetId: song.id,
        details: { before: list(before), after: list(refs.map((x) => ({ usfm_ref: x.usfm, section_label: x.label }))) } });
    });
    sendJson(res, 200, await songScripture(song.id));
  }));

  // Feature route modules (Phases 3-6), registered before the catalog routes.
  const routeCtx = { r, store, auth, catalog, scripture, youtube, youtubeDailySearchCap, adminIds, clientIp, isSecure, trustProxy, hub, log };
  registerListenerRoutes(routeCtx);
  registerChurchRoutes(routeCtx);
  registerChurchSongRoutes(routeCtx);
  registerHymnalRoutes(routeCtx);
  registerAccountRoutes(routeCtx);

  // ---------------- catalog ----------------
  r.get('/api/home', auth(async ({ res, user, query }) => {
    const lang = requestLang(query, user);
    const taste = await recommender.scoresForUser(user.id);
    const [dw, daily, onRepeat, followRows, allArtists] = await Promise.all([
      recommender.discoverWeekly(user.id, 12, { language: lang, taste }),
      recommender.dailyMixes(user.id, 3, { language: lang, taste }),
      onRepeatIds(user.id),
      store.all('SELECT artist_id FROM followed_artists WHERE user_id = ? ORDER BY added_at DESC', [user.id]),
      catalog.artists({ language: lang }),
    ]);
    const mixes = [];
    if (dw.ids.length) mixes.push(dw);
    for (const m of daily) if (m.ids.length) mixes.push(m);
    if (onRepeat.length >= 3) mixes.push(onRepeatMix(onRepeat));

    const following = followRows.map((x) => x.artist_id);
    const langArtists = allArtists.filter((a) => a.language === lang && !following.includes(a.id)).map((a) => a.id);
    const related = new Map();
    for (const a of following) {
      for (const rel of await recommender.relatedArtists(a, 4)) if (!following.includes(rel.id)) related.set(rel.id, (related.get(rel.id) || 0) + rel.score);
    }
    const suggested = [...new Set([...langArtists, ...[...related.entries()].sort((a, b) => b[1] - a[1]).map(([id]) => id), ...allArtists.map((a) => a.id).filter((id) => !following.includes(id))])];

    const [madeForYou, recommended, recent, popular, newReleases, editorial, suggestedArtists] = await Promise.all([
      Promise.all(mixes.map((m) => mixCard(m))),
      recommender.recommendForLanguage(user.id, lang, 12, { taste }).then((ids) => catalog.tracksByIds(ids)),
      recentTracks(user.id, 8),
      catalog.popular(7, 10, lang),
      catalog.albums({ newest: true, limit: 6, language: lang }),
      catalog.editorialPlaylists(),
      catalog.artistsByIds(suggested.slice(0, 6)),
    ]);
    sendJson(res, 200, {
      language: lang, recommended, recent, made_for_you: madeForYou, popular,
      new_releases: newReleases, editorial, suggested_artists: suggestedArtists,
    });
  }));

  /** The ?lang= song language the client asked for, else the user's saved one. */
  function requestLang(query, user) {
    return songLanguage(query.get('lang'), songLanguage(user.language));
  }

  const onRepeatMix = (ids) => ({ kind: 'on-repeat', title: 'On Repeat', description: 'The songs you can’t stop playing right now.', ids });

  async function mixCard(m, tracks = null) {
    tracks = tracks || (await catalog.tracksByIds(m.ids.slice(0, 16)));
    return { kind: m.kind, title: m.title, description: m.description, covers: [...new Set(tracks.map((t) => t.album.cover))].slice(0, 4), track_count: m.ids.length };
  }

  async function onRepeatIds(userId) {
    const rows = await store.all('SELECT track_id, COUNT(*) AS n FROM streams WHERE user_id = ? AND ended_at > ? GROUP BY track_id HAVING COUNT(*) >= 2 ORDER BY n DESC, track_id LIMIT 20',
      [userId, Date.now() - 30 * 86400000]);
    return rows.map((x) => x.track_id);
  }

  async function recentTracks(userId, limit) {
    const rows = await store.all(`SELECT track_id, MAX(ts) AS ts FROM (
        SELECT track_id, server_ts AS ts FROM events WHERE user_id = ? AND type = 'play_start' AND track_id IS NOT NULL
        UNION ALL SELECT track_id, ended_at AS ts FROM streams WHERE user_id = ?) recent
      GROUP BY track_id ORDER BY ts DESC LIMIT ?`, [userId, userId, limit]);
    const playedAt = new Map(rows.map((x) => [x.track_id, x.ts]));
    return (await catalog.tracksByIds(rows.map((x) => x.track_id))).map((t) => ({ ...t, played_at: playedAt.get(t.id) }));
  }

  r.get('/api/made-for-you/:kind', auth(async ({ res, user, params, query }) => {
    const lang = requestLang(query, user);
    let mix;
    if (params.kind === 'discover-weekly') mix = await recommender.discoverWeekly(user.id, 12, { language: lang });
    else if (params.kind === 'on-repeat') mix = onRepeatMix(await onRepeatIds(user.id));
    else if (/^daily-mix-\d$/.test(params.kind)) mix = (await recommender.dailyMixes(user.id, 3, { language: lang })).find((m) => m.kind === params.kind);
    if (!mix) throw new HttpError(404, 'Mix not found');
    const tracks = await catalog.tracksByIds(mix.ids);
    sendJson(res, 200, { ...(await mixCard(mix, tracks.slice(0, 16))), uri: toUri('mix', mix.kind), period: mix.period || null, tracks });
  }));

  r.get('/api/radio/:id', auth(async ({ res, params, query, user }) => {
    const lang = requestLang(query, user);
    const seed = await catalog.track(params.id);
    if (!seed) throw new HttpError(404, 'Track not found');
    const scored = await recommender.similarTracks(params.id, 19, { language: lang });
    const tracks = await catalog.tracksByIds([params.id, ...scored.map((s) => s.id)]);
    // Pair scores by id: tracksByIds drops unknown ids, so indexes may not line up.
    const simById = new Map(scored.map((s) => [s.id, s.similarity]));
    sendJson(res, 200, {
      kind: 'radio', uri: toUri('radio', params.id), title: `${seed.title} Radio`,
      description: `Tracks similar to ${seed.title} by ${seed.artist.name}, from listening patterns and audio features.`,
      covers: [seed.album.cover], tracks: tracks.map((t) => (t.id === params.id ? t : { ...t, similarity: Math.round(simById.get(t.id) * 100) / 100 })),
    });
  }));

  // The catalog first, always. With live=1 (the client sends it once typing has
  // stopped) and too few songs found, YouTube may be searched once and its best
  // music videos added (server/live-search.js); `live` says what happened.
  r.get('/api/search', auth(async ({ req, res, user, query }) => {
    await rateLimit(store, `${limitKey(user)}:search`, { limit: 120, windowSec: 60, message: 'Too many searches, wait a minute' });
    const q = (query.get('q') || '').slice(0, 100);
    let result = await songSearch.search(q, user);
    // Songs found by their words, a theme or Scripture may not be the song looked
    // for, so only those found by title count as "already in the catalog".
    const localSongs = result.songs.items.filter((s) => !s.match).length;
    const live = await liveSearch.run({ req, user, q, wanted: query.get('live') === '1', localSongs });
    if (live === 'searched') result = await songSearch.search(q, user);
    sendJson(res, 200, { ...result, live });
  }));

  r.get('/api/browse/genres', auth(async ({ res }) => {
    const [genres, playlists, themes] = await Promise.all([catalog.genres(), catalog.editorialPlaylists(), catalog.themes()]);
    sendJson(res, 200, { genres, playlists, themes });
  }));
  r.get('/api/genres/:name', auth(async ({ res, params }) => sendJson(res, 200, await catalog.genre(params.name))));

  // Tracks by id, and songs' YouTube videos by "yt:<source id>".
  r.get('/api/tracks', auth(async ({ res, query, user }) => {
    const ids = (query.get('ids') || '').split(',').filter(Boolean).slice(0, 100);
    sendJson(res, 200, { tracks: await catalog.itemsByIds(ids, ids.some(videoSourceId) ? await memberOrgIds(store, user) : []) });
  }));
  r.get('/api/tracks/:id', auth(async ({ res, params }) => {
    const t = await catalog.track(params.id);
    if (!t) throw new HttpError(404, 'Track not found');
    sendJson(res, 200, t);
  }));

  // Manifest: which file to fetch, signed CDN-style URLs, seek info and the
  // loudness normalization gain. The client never builds media URLs itself.
  r.get('/api/tracks/:id/manifest', auth(async ({ res, params, query }) => {
    const [t, files] = await Promise.all([
      store.get('SELECT id, duration_ms, loudness_lufs, peak_db FROM tracks WHERE id = ?', [params.id]),
      store.all('SELECT * FROM track_files WHERE track_id = ? ORDER BY quality', [params.id]),
    ]);
    if (!t) throw new HttpError(404, 'Track not found');
    const quality = QUALITIES.includes(query.get('quality')) ? query.get('quality') : 'high';
    const f = files.find((x) => x.quality === quality) || files.find((x) => x.quality === 'high') || files[0];
    if (!f) throw new HttpError(404, 'No audio for this track');
    const url = signMediaPath(secret, '/' + f.file);
    const bytesPerSecond = f.sample_rate * 2;
    sendJson(res, 200, {
      track_id: t.id,
      duration_ms: t.duration_ms,
      file: { quality: f.quality, mime: f.mime, bitrate_kbps: f.bitrate_kbps, sample_rate: f.sample_rate, bytes: f.bytes, url, cdn_urls: [url] },
      available_qualities: files.map((x) => ({ quality: x.quality, bitrate_kbps: x.bitrate_kbps, allowed: true })),
      normalization: { loudness_lufs: round(t.loudness_lufs, 2), peak_db: round(t.peak_db, 2), target_lufs: TARGET_LUFS, gain_db: round(normalizationGainDb(t.loudness_lufs, t.peak_db, TARGET_LUFS), 2) },
      seektable: { header_bytes: f.header_bytes, bytes_per_second: bytesPerSecond, chunk_bytes: 16384, chunks: Math.ceil(f.bytes / 16384) },
      expires_in: 3600,
    });
  }));

  r.get('/api/albums/:id', auth(async ({ res, params }) => {
    const a = await catalog.album(params.id);
    if (!a) throw new HttpError(404, 'Album not found');
    sendJson(res, 200, a);
  }));

  r.get('/api/artists/:id', auth(async ({ res, params, user }) => {
    const a = await catalog.artist(params.id);
    if (!a) throw new HttpError(404, 'Artist not found');
    const [related, following] = await Promise.all([
      recommender.relatedArtists(params.id, 5).then((rel) => catalog.artistsByIds(rel.map((x) => x.id))),
      store.get('SELECT 1 AS x FROM followed_artists WHERE user_id = ? AND artist_id = ?', [user.id, params.id]),
    ]);
    sendJson(res, 200, { ...a, related, following: !!following });
  }));

  r.get('/api/playlists/:id', auth(async ({ res, params, user }) => {
    const p = await catalog.playlist(params.id, await memberOrgIds(store, user));
    if (!p || (!p.is_public && p.owner.id !== user.id)) throw new HttpError(404, 'Playlist not found');
    sendJson(res, 200, { ...p, is_owner: p.owner.id === user.id });
  }));

  // ---------------- library ----------------
  r.get('/api/me/library', auth(async ({ res, user }) => {
    const [liked, likedVideos, followRows, playlists] = await Promise.all([
      store.get('SELECT COUNT(*) AS n FROM liked_tracks WHERE user_id = ?', [user.id]),
      memberOrgIds(store, user).then((orgIds) => catalog.likedVideoCount(user.id, orgIds)),
      store.all('SELECT artist_id FROM followed_artists WHERE user_id = ? ORDER BY added_at DESC', [user.id]),
      catalog.userPlaylists(user.id),
    ]);
    sendJson(res, 200, { liked_count: liked.n + likedVideos, playlists, artists: await catalog.artistsByIds(followRows.map((x) => x.artist_id)) });
  }));

  r.get('/api/me/liked', auth(async ({ res, user }) => {
    sendJson(res, 200, { tracks: await catalog.liked(user.id, await memberOrgIds(store, user)) });
  }));
  r.get('/api/me/liked/ids', auth(async ({ res, user }) => {
    const [tracks, videos] = await Promise.all([
      store.all('SELECT track_id FROM liked_tracks WHERE user_id = ?', [user.id]),
      store.all('SELECT source_id FROM liked_sources WHERE user_id = ?', [user.id]),
    ]);
    sendJson(res, 200, { ids: [...tracks.map((x) => x.track_id), ...videos.map((x) => `yt:${x.source_id}`)] });
  }));
  // The id is a track's, or "yt:<source id>" for a song's YouTube video.
  r.put('/api/me/liked/:id', auth(async ({ res, user, params }) => {
    const sourceId = videoSourceId(params.id);
    if (sourceId) {
      if (!(await catalog.videosByIds([sourceId], await memberOrgIds(store, user))).length) throw new HttpError(404, 'Video not found');
      await store.run('INSERT INTO liked_sources (user_id, source_id, added_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [user.id, sourceId, Date.now()]);
      return sendJson(res, 200, { ok: true });
    }
    if (!(await store.get('SELECT 1 AS x FROM tracks WHERE id = ?', [params.id]))) throw new HttpError(404, 'Track not found');
    await store.run('INSERT INTO liked_tracks (user_id, track_id, added_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [user.id, params.id, Date.now()]);
    sendJson(res, 200, { ok: true });
  }));
  r.delete('/api/me/liked/:id', auth(async ({ res, user, params }) => {
    const sourceId = videoSourceId(params.id);
    if (sourceId) await store.run('DELETE FROM liked_sources WHERE user_id = ? AND source_id = ?', [user.id, sourceId]);
    else await store.run('DELETE FROM liked_tracks WHERE user_id = ? AND track_id = ?', [user.id, params.id]);
    sendJson(res, 200, { ok: true });
  }));

  r.put('/api/me/following/:id', auth(async ({ res, user, params }) => {
    if (!(await store.get('SELECT 1 AS x FROM artists WHERE id = ?', [params.id]))) throw new HttpError(404, 'Artist not found');
    await store.run('INSERT INTO followed_artists (user_id, artist_id, added_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING', [user.id, params.id, Date.now()]);
    sendJson(res, 200, { ok: true });
  }));
  r.delete('/api/me/following/:id', auth(async ({ res, user, params }) => {
    await store.run('DELETE FROM followed_artists WHERE user_id = ? AND artist_id = ?', [user.id, params.id]);
    sendJson(res, 200, { ok: true });
  }));

  r.get('/api/me/recent', auth(async ({ res, user }) => sendJson(res, 200, { tracks: await recentTracks(user.id, 30) })));

  r.get('/api/me/stats', auth(async ({ res, user, query }) => {
    const since = Date.now() - 365 * 86400000;
    const args = [user.id, since];
    const [totals, topTracks, topArtists, genres, times, skips] = await Promise.all([
      store.get('SELECT COUNT(*) AS streams, COALESCE(SUM(ms_played), 0) AS ms FROM streams WHERE user_id = ? AND ended_at > ?', args),
      store.all('SELECT track_id, COUNT(*) AS n FROM streams WHERE user_id = ? AND ended_at > ? GROUP BY track_id ORDER BY n DESC, track_id LIMIT 5', args),
      store.all('SELECT t.artist_id, COUNT(*) AS n FROM streams s JOIN tracks t ON t.id = s.track_id WHERE s.user_id = ? AND s.ended_at > ? GROUP BY t.artist_id ORDER BY n DESC, t.artist_id LIMIT 5', args),
      store.all('SELECT t.genre, COUNT(*) AS n FROM streams s JOIN tracks t ON t.id = s.track_id WHERE s.user_id = ? AND s.ended_at > ? GROUP BY t.genre ORDER BY n DESC, t.genre', args),
      store.all('SELECT ended_at FROM streams WHERE user_id = ? AND ended_at > ?', args),
      store.get("SELECT COUNT(*) AS n FROM events WHERE user_id = ? AND type = 'play_end' AND ms_played < ?", [user.id, STREAM_THRESHOLD_MS]),
    ]);
    // Bucket by the listener's clock (?tz=), not the server's: hosted servers run in UTC.
    const hourOf = hourIn(query.get('tz'));
    const hours = new Array(24).fill(0);
    for (const row of times) hours[hourOf(row.ended_at)]++;
    const trackPlays = new Map(topTracks.map((x) => [x.track_id, x.n]));
    const artistPlays = new Map(topArtists.map((x) => [x.artist_id, x.n]));
    const [tt, ta] = await Promise.all([catalog.tracksByIds([...trackPlays.keys()]), catalog.artistsByIds([...artistPlays.keys()])]);
    sendJson(res, 200, {
      streams: totals.streams, minutes: Math.round(totals.ms / 60000), short_plays: skips.n,
      top_tracks: tt.map((t) => ({ ...t, plays: trackPlays.get(t.id) })),
      top_artists: ta.map((a) => ({ ...a, plays: artistPlays.get(a.id) })),
      genres, hours,
    });
  }));

  // ---------------- playlists ----------------
  const ownPlaylist = async (user, id) => {
    const p = await store.get('SELECT * FROM playlists WHERE id = ?', [id]);
    if (!p) throw new HttpError(404, 'Playlist not found');
    if (p.owner_id !== user.id) throw new HttpError(403, 'Not your playlist');
    return p;
  };
  // Call first in any transaction that changes a playlist's tracks: on Postgres
  // the UPDATE locks the playlist row, so concurrent edits to one playlist run
  // one after another instead of picking the same positions. (SQLite runs
  // transactions one at a time anyway.)
  const touch = (s, id) => s.run('UPDATE playlists SET updated_at = ? WHERE id = ?', [Date.now(), id]);
  const cleanName = (s, max) => (typeof s === 'string' ? s.replace(/[\u0000-\u001f]/g, '').trim().slice(0, max) : '');

  r.post('/api/playlists', auth(async ({ req, res, user }) => {
    const body = await readJson(req);
    const count = (await store.get('SELECT COUNT(*) AS n FROM playlists WHERE owner_id = ?', [user.id])).n;
    const name = cleanName(body.name, 100) || `My Playlist #${count + 1}`;
    const id = randomId();
    const colors = ['#3d5a80', '#7b2d8b', '#2a7f62', '#b5543c', '#5b4bdb', '#8a6d1f'];
    const now = Date.now();
    const orgIds = await memberOrgIds(store, user);
    await store.tx(async (t) => {
      await t.run('INSERT INTO playlists (id, owner_id, name, description, color, is_public, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [id, user.id, name, cleanName(body.description, 300), colors[count % colors.length], body.is_public && !isDemo(user) ? 1 : 0, now, now]);
      if (Array.isArray(body.track_ids)) await addTracks(t, id, body.track_ids, orgIds);
      await syncPlaylistSearch(t, id); // a playlist created public must be searchable right away
    });
    sendJson(res, 201, await catalog.playlist(id, orgIds));
  }));

  r.patch('/api/playlists/:id', auth(async ({ req, res, user, params }) => {
    await ownPlaylist(user, params.id);
    const body = await readJson(req);
    const sets = [], vals = [];
    if (body.name !== undefined) {
      const name = cleanName(body.name, 100);
      if (!name) throw new HttpError(400, 'Name cannot be empty');
      sets.push('name = ?'); vals.push(name);
    }
    if (body.description !== undefined) { sets.push('description = ?'); vals.push(cleanName(body.description, 300)); }
    if (body.is_public !== undefined) {
      // Everyone shares the demo account, so its playlists stay out of search.
      if (body.is_public && isDemo(user)) throw new HttpError(403, 'Demo playlists stay private. Sign up to share a playlist.', 'demo_private');
      sets.push('is_public = ?'); vals.push(body.is_public ? 1 : 0);
    }
    sets.push('updated_at = ?'); vals.push(Date.now());
    await store.tx(async (t) => {
      await t.run(`UPDATE playlists SET ${sets.join(', ')} WHERE id = ?`, [...vals, params.id]);
      await syncPlaylistSearch(t, params.id);
    });
    sendJson(res, 200, await catalog.playlist(params.id, await memberOrgIds(store, user)));
  }));

  r.delete('/api/playlists/:id', auth(async ({ res, user, params }) => {
    await ownPlaylist(user, params.id);
    await store.tx(async (t) => {
      await t.run('DELETE FROM search_index WHERE kind = ? AND ref_id = ?', ['playlist', params.id]);
      await t.run('DELETE FROM playlists WHERE id = ?', [params.id]);
    });
    sendJson(res, 200, { ok: true });
  }));

  /** Add tracks and YouTube videos ("yt:<source id>") at the end; ids that don't exist, or aren't this user's to see, are skipped. */
  async function addTracks(t, playlistId, ids, orgIds) {
    const wanted = ids.filter((x) => typeof x === 'string').slice(0, 200);
    if (!wanted.length) return 0;
    const unique = [...new Set(wanted)];
    const trackIds = unique.filter((id) => !videoSourceId(id));
    const exists = new Set(trackIds.length ? (await t.all(`SELECT id FROM tracks WHERE id IN (${inList(trackIds)})`, trackIds)).map((x) => x.id) : []);
    for (const v of await catalog.videosByIds(unique.map(videoSourceId).filter(Boolean), orgIds, t)) exists.add(v.id);
    const valid = wanted.filter((id) => exists.has(id));
    if (!valid.length) return 0;
    const start = (await t.get('SELECT COALESCE(MAX(position) + 1, 0) AS p FROM playlist_tracks WHERE playlist_id = ?', [playlistId])).p;
    const now = Date.now();
    await t.run(`INSERT INTO playlist_tracks (playlist_id, track_id, source_id, position, added_at) VALUES ${valid.map(() => '(?, ?, ?, ?, ?)').join(', ')}`,
      valid.flatMap((id, i) => [playlistId, videoSourceId(id) ? null : id, videoSourceId(id), start + i, now]));
    return valid.length;
  }

  /** Give rows (playlist_tracks ids, in order) positions 0..n-1 in one statement. */
  async function setPositions(t, playlistId, rowIds) {
    if (!rowIds.length) return;
    await t.run(`UPDATE playlist_tracks SET position = CASE id ${rowIds.map(() => 'WHEN ? THEN ?').join(' ')} ELSE position END WHERE playlist_id = ?`,
      [...rowIds.flatMap((id, i) => [id, i]), playlistId]);
  }

  async function syncPlaylistSearch(t, id) {
    const p = await t.get('SELECT * FROM playlists WHERE id = ?', [id]);
    await t.run('DELETE FROM search_index WHERE kind = ? AND ref_id = ?', ['playlist', id]);
    if (p && p.is_public) {
      await t.run('INSERT INTO search_index (kind, ref_id, title, subtitle, folded) VALUES (?, ?, ?, ?, ?)',
        ['playlist', id, p.name, p.description, searchText(p.name, p.description)]);
    }
  }

  r.post('/api/playlists/:id/tracks', auth(async ({ req, res, user, params }) => {
    await ownPlaylist(user, params.id);
    const { track_ids } = await readJson(req);
    if (!Array.isArray(track_ids) || !track_ids.length) throw new HttpError(400, 'track_ids required');
    const orgIds = await memberOrgIds(store, user);
    const added = await store.tx(async (t) => {
      await touch(t, params.id);
      return addTracks(t, params.id, track_ids, orgIds);
    });
    sendJson(res, 200, { added });
  }));

  r.delete('/api/playlists/:id/tracks/:position', auth(async ({ res, user, params }) => {
    await ownPlaylist(user, params.id);
    if (!/^\d{1,9}$/.test(params.position)) throw new HttpError(400, 'Bad position');
    const pos = Number(params.position);
    await store.tx(async (t) => {
      await touch(t, params.id);
      const rows = await t.all('SELECT id, position FROM playlist_tracks WHERE playlist_id = ? ORDER BY position, id', [params.id]);
      const i = rows.findIndex((x) => x.position === pos);
      if (i < 0) return; // already gone, e.g. a double click
      await t.run('DELETE FROM playlist_tracks WHERE id = ?', [rows[i].id]);
      rows.splice(i, 1);
      await setPositions(t, params.id, rows.map((x) => x.id));
    });
    sendJson(res, 200, { ok: true });
  }));

  r.post('/api/playlists/:id/move', auth(async ({ req, res, user, params }) => {
    await ownPlaylist(user, params.id);
    const { from, to } = await readJson(req);
    await store.tx(async (t) => {
      await touch(t, params.id);
      // Positions as the playlist shows them: there is a gap where a video's song was deleted.
      const rows = await t.all('SELECT id, position FROM playlist_tracks WHERE playlist_id = ? ORDER BY position, id', [params.id]);
      const [i, j] = [from, to].map((p) => rows.findIndex((x) => x.position === p));
      if (i < 0 || j < 0) throw new HttpError(400, 'Bad positions');
      const [moved] = rows.splice(i, 1);
      rows.splice(j, 0, moved);
      await setPositions(t, params.id, rows.map((x) => x.id));
    });
    sendJson(res, 200, await catalog.playlist(params.id, await memberOrgIds(store, user)));
  }));

  // ---------------- events ----------------
  r.post('/api/events', auth(async ({ req, res, user }) => {
    sendJson(res, 200, await events.ingest(user, await readJson(req, 512 * 1024, { allowText: true })));
  }));

  // ---------------- connect ----------------
  // Connect keeps devices in this process's memory. On a serverless host each
  // instance has its own hub, so devices only see each other when their
  // requests land on the same instance.
  r.get('/api/connect/dealer', auth(({ req, res, user, query }) => {
    hub.open(user.id, req, res, { id: query.get('device_id'), name: query.get('name'), type: query.get('type'), session: user.token });
    return 'stream';
  }));
  r.get('/api/connect/devices', auth(({ res, user }) => sendJson(res, 200, { devices: hub.devices(user.id) })));
  r.post('/api/connect/state', auth(async ({ req, res, user }) => {
    const body = await readJson(req);
    sendJson(res, 200, hub.reportState(user.id, String(body.device_id || ''), body.state || {}));
  }));
  r.post('/api/connect/command', auth(async ({ req, res, user }) => {
    const body = await readJson(req);
    sendJson(res, 200, hub.command(user.id, String(body.device_id || ''), body.command));
  }));
  r.post('/api/connect/transfer', auth(async ({ req, res, user }) => {
    const body = await readJson(req);
    sendJson(res, 200, hub.transfer(user.id, String(body.device_id || ''), { play: body.play !== false }));
  }));

  // ---------------- internals ("under the hood") ----------------
  r.get('/api/internals', auth(async ({ res }) => {
    const [counts, media, loud, eventStats] = await Promise.all([
      store.get(`SELECT (SELECT COUNT(*) FROM tracks) AS tracks, (SELECT COUNT(*) FROM albums) AS albums, (SELECT COUNT(*) FROM artists) AS artists,
        (SELECT COUNT(*) FROM users WHERE is_simulated = 0) AS users, (SELECT COUNT(*) FROM users WHERE is_simulated = 1) AS simulated_users,
        (SELECT COUNT(*) FROM streams) AS streams, (SELECT COUNT(*) FROM playlists) AS playlists`),
      store.all('SELECT quality, COUNT(*) AS files, SUM(bytes) AS bytes, MAX(bitrate_kbps) AS kbps FROM track_files GROUP BY quality ORDER BY quality'),
      store.get('SELECT MIN(loudness_lufs) AS min, MAX(loudness_lufs) AS max, AVG(loudness_lufs) AS avg FROM tracks'),
      events.stats(),
    ]);
    await recommender.ready();
    sendJson(res, 200, {
      server: { uptime_s: Math.round((Date.now() - metrics.started_at) / 1000), node: process.version, requests: metrics.requests, database: store.kind },
      catalog: counts, media, loudness: { ...loud, target: TARGET_LUFS },
      streaming: { range_requests: metrics.media_range_requests, full_requests: metrics.media_full_requests, bytes_requested: metrics.media_bytes_requested },
      recommender: { ...recommender.stats, trained_at: recommender.trainedAt },
      events: eventStats, connect: hub.stats(),
    });
  }));

  // A full retrain is CPU-heavy, so it is rate-limited across all users.
  r.post('/api/internals/retrain', auth(async ({ res }) => {
    await rateLimit(store, 'global:retrain', { limit: 2, windowSec: 60, message: 'The recommender was just retrained, try again in a minute' });
    sendJson(res, 200, await recommender.train({ fresh: true }));
  }));

  // ---------------- request handling ----------------
  async function route(req, res) {
    metrics.requests++;
    for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.setHeader(k, v);
    const url = new URL(req.url, 'http://localhost');
    const pathname = url.pathname;

    if (pathname.startsWith('/api/')) {
      // The API serves this app's own pages only. Browsers mark requests that
      // other sites cause (links, forms, scripts) with Sec-Fetch-Site; refuse
      // them for every method, since some GETs change state (Connect's dealer
      // registers a device). Writes also need a matching Origin.
      const site = req.headers['sec-fetch-site'];
      if (site === 'cross-site' || site === 'same-site') throw new HttpError(403, 'Cross-origin request refused');
      if (!['GET', 'HEAD'].includes(req.method) && !sameOrigin(req, { trustProxy })) throw new HttpError(403, 'Cross-origin request refused');
      const m = r.match(req.method, pathname);
      if (!m) throw new HttpError(404, 'Not found');
      if (m.methodNotAllowed) throw new HttpError(405, 'Method not allowed');
      const ctx = { req, res, params: m.params, query: url.searchParams };
      await m.handler(ctx);
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Method not allowed');

    // Audio files: signed URL required; served with byte-range support.
    const media = /^\/media\/(low|high)\/([A-Za-z0-9]{22})\.wav$/.exec(pathname);
    if (media) {
      if (!verifyMediaSignature([secret, previousSecret], pathname, url.searchParams.get('exp'), url.searchParams.get('sig'))) throw new HttpError(403, 'Invalid or expired media signature');
      const file = path.join(dataDir, 'media', media[1], media[2] + '.wav');
      if (!fs.existsSync(file)) throw new HttpError(404, 'Not found');
      if (req.headers.range) {
        metrics.media_range_requests++;
        const m2 = /bytes=(\d+)-(\d*)/.exec(req.headers.range);
        if (m2) metrics.media_bytes_requested += (m2[2] ? Number(m2[2]) + 1 : fs.statSync(file).size) - Number(m2[1]);
      } else {
        metrics.media_full_requests++;
        metrics.media_bytes_requested += fs.statSync(file).size;
      }
      return serveRange(req, res, file, 'audio/wav', { 'Cache-Control': 'private, max-age=3600' });
    }

    if (pathname.startsWith('/art/')) {
      const file = safeJoin(path.join(dataDir, 'art'), pathname.slice(5));
      if (file && serveFile(req, res, file, { cacheControl: 'public, max-age=86400' })) return;
      throw new HttpError(404, 'Not found');
    }

    if (pathname.startsWith('/docs/')) {
      const file = safeJoin(docsDir, pathname.slice(6));
      if (file && file.endsWith('.md') && serveFile(req, res, file)) return;
      throw new HttpError(404, 'Not found');
    }

    const file = safeJoin(publicDir, pathname === '/' ? 'index.html' : pathname);
    // The slide background photographs never change under a name: cached for a day, as vercel.json says.
    const cacheControl = pathname.startsWith('/img/backgrounds/') ? 'public, max-age=86400' : 'no-cache';
    if (file && serveFile(req, res, file, { cacheControl, headers: pathname === '/sw.js' ? { 'Service-Worker-Allowed': '/' } : {} })) return;
    // SPA fallback (hash routing makes this rare, but deep links still work)
    if (!path.extname(pathname)) return serveFile(req, res, path.join(publicDir, 'index.html'));
    throw new HttpError(404, 'Not found');
  }

  /** Node-style (req, res) handler: used by the HTTP server here and by serverless hosts. */
  function handler(req, res) {
    return route(req, res).catch((err) => {
      if (res.headersSent) { try { res.end(); } catch { /* ignore */ } return; }
      const status = err instanceof HttpError ? err.status : 500;
      if (status >= 500) log('[error]', req.method, req.url, err);
      sendJson(res, status, { error: { status, message: status >= 500 ? 'Internal server error' : err.message, code: err.code } }, status < 500 ? err.headers : undefined);
    });
  }

  const server = http.createServer(handler);
  server.keepAliveTimeout = 65_000;

  function close() {
    hub.close();
    recommender.stop();
    clearInterval(housekeepingTimer);
    clearInterval(streamTimer);
    server.closeAllConnections?.();
    return new Promise((resolve) => {
      const done = () => store.close().then(resolve, resolve);
      if (server.listening) server.close(done);
      else done();
    });
  }

  return { server, handler, store, recommender, hub, events, close };
}

/** Hour of day (0-23) of an epoch-ms time in an IANA time zone, or in the server's zone if tz is missing or unknown. */
function hourIn(tz) {
  let fmt;
  try {
    fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz?.slice(0, 64) || undefined, hour: 'numeric', hourCycle: 'h23' });
  } catch {
    fmt = new Intl.DateTimeFormat('en-US', { hour: 'numeric', hourCycle: 'h23' });
  }
  return (ms) => Number(fmt.formatToParts(ms).find((p) => p.type === 'hour').value) % 24;
}

/**
 * The client's IP address, for per-address rate limits. Behind the proxy it is
 * the last X-Forwarded-For entry: the proxy appends the address it saw, and
 * anything to the left of it came from the client (Vercel replaces the header
 * with the client's address alone). Anything that isn't an IP counts as one
 * shared "unknown" client.
 */
export function clientAddress(req, { trustProxy = false } = {}) {
  const forwarded = trustProxy ? String(req.headers['x-forwarded-for'] || '').split(',').map((x) => x.trim()).filter(Boolean).pop() : '';
  // Some proxies write "1.2.3.4:5678" or "[2001:db8::1]:5678".
  const ip = (forwarded || req.socket?.remoteAddress || '').replace(/^\[([^\]]+)\](?::\d+)?$|^(\d{1,3}(?:\.\d{1,3}){3}):\d+$/, '$1$2');
  return net.isIP(ip) ? ip : 'unknown';
}

/** Whether the browser reached us over HTTPS (behind the proxy, it says so in X-Forwarded-Proto). */
export function isSecure(req, { trustProxy = false } = {}) {
  return !!req.socket?.encrypted || (trustProxy && req.headers['x-forwarded-proto'] === 'https');
}

/**
 * CSRF check for state-changing requests: the browser's Origin header must be
 * this app's own origin (scheme and host). Forwarded headers count only behind
 * the proxy (trustProxy); anyone can send them to a bare server.
 */
export function sameOrigin(req, { trustProxy = false } = {}) {
  const origin = req.headers.origin;
  if (!origin) {
    // Older browsers, curl and the tests omit Origin. Browsers that send
    // Sec-Fetch-Site still say where the request came from.
    const site = req.headers['sec-fetch-site'];
    return !site || site === 'same-origin' || site === 'none';
  }
  const host = (trustProxy && req.headers['x-forwarded-host']) || req.headers.host;
  if (!host) return false;
  const scheme = isSecure(req, { trustProxy }) ? 'https' : 'http';
  try {
    return new URL(origin).origin === new URL(`${scheme}://${host}`).origin; // "null" (sandboxed frames) throws → refused
  } catch {
    return false;
  }
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
