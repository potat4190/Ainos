// A church's songs: its own songs, its own lyrics for catalog songs, its
// arrangements, and the slides made from them. Registered by createApp
// (server/app.js) with the shared context.
//
// The same isolation rule as church-routes.js (spec 5.2): every route starts
// with requireRole(), and every query carries the org in its WHERE. A song is
// reachable when it is global or the church's own; what a church writes about
// a global song (lyrics, arrangements) is its own row, seen by it alone.
import { HttpError, sendJson, readJson } from './http.js';
import { rateLimit } from './auth.js';
import { audit } from './audit.js';
import { str, oneOf } from './validate.js';
import { randomId, sectionText } from './util.js';
import { inList } from './store.js';
import { toSlides } from './slides.js';
import { SECTION_LABEL } from './songs.js';
import { requireRole, orgTx } from './orgs.js';
import { limitKey } from './demo.js';
import { SONG_LANGUAGES } from './languages.js';
import { orgHymnal, hymnNumbers, slideHymns, songOpen, visibleTo } from './hymnals.js';
import { songAttribution } from './attribution.js';
import { SECTION_ORDER } from '../public/js/lyrics-parse.js';
import { inScript, SCRIPTS } from '../public/js/translit.js';
import { LIMITS, bad, notFound, idParam, optionalId, splitLines, parseJson, checkedLyrics } from './church-common.js';

/** The arrangement a church's own lyrics come with: replaced with them, never renamed or deleted by itself. */
const DEFAULT = 'Default';
const bySection = (a, b) => SECTION_ORDER.indexOf(a.label) - SECTION_ORDER.indexOf(b.label);
const byName = (a, b) => a.name.localeCompare(b.name);

/** A song this church may see (global, or its own), or 404. */
async function songRow(q, orgId, id) {
  const open = songOpen('s', [orgId]);
  const row = await q.get(`SELECT s.id, s.title, s.artist, s.language, s.ccli_number, s.org_id FROM songs s
    WHERE s.id = ? AND (s.org_id IS NULL OR s.org_id = ?) AND ${open.sql}`, [idParam(id, 'Song not found'), orgId, ...open.params]);
  if (!row) throw notFound('Song not found');
  return row;
}

/**
 * The hymnals a song is in: { place: { name, number } of the first this church
 * may use, or null; locked }. Locked = a church may not change its words.
 */
async function hymnalOf(q, orgId, song) {
  const v = visibleTo([orgId]);
  const rows = await q.all(`SELECT h.name, h.license, e.number, CASE WHEN ${v.sql} THEN 1 ELSE 0 END AS may_use
    FROM hymnal_entries e JOIN hymnals h ON h.id = e.hymnal_id WHERE e.song_id = ? ORDER BY e.number, h.id`, [...v.params, song.id]);
  const shown = rows.find((x) => Number(x.may_use) === 1);
  // The church's own hymnal is loaded from its file (hymnal-import.js), which an
  // edit here would fight with; a "no derivatives" license forbids changed words.
  const locked = rows.length > 0 && (song.org_id !== null || rows.some((x) => /\bND\b/i.test(x.license ?? '')));
  return { place: shown ? { name: shown.name, number: Number(shown.number) } : null, locked };
}
async function assertNotHymnal(q, orgId, song) {
  if ((await hymnalOf(q, orgId, song)).locked) throw new HttpError(409, 'This song’s words come from a hymnal and can’t be changed here', 'hymnal_song');
}

/** A church's arrangements of one song, with the global ones: { id, name, section_order, own }. */
async function arrangementsOf(q, orgId, songIds) {
  if (!songIds.length) return [];
  const rows = await q.all(`SELECT id, song_id, org_id, name, section_order FROM song_arrangements WHERE song_id IN (${inList(songIds)}) AND (org_id IS NULL OR org_id = ?)`, [...songIds, orgId]);
  return rows.map((x) => {
    const order = parseJson(x.section_order, []);
    return { id: x.id, song_id: x.song_id, name: x.name, section_order: Array.isArray(order) ? order : [], own: x.org_id !== null };
  }).sort((a, b) => Number(b.own) - Number(a.own) || Number(b.name === DEFAULT) - Number(a.name === DEFAULT) || byName(a, b));
}
const arrangementDto = ({ id, name, section_order, own }) => ({ id, name, section_order, own, fixed: own && name === DEFAULT });

/** How to play a song, named for a picker. */
const sourceDto = (s) => (s.source === 'ainos'
  ? { id: s.id, source: 'ainos', name: s.track.title, by: s.track.artist.name }
  : { id: s.id, source: 'youtube', name: s.youtube.title, by: s.youtube.channelTitle });

/** What a setlist item can pick for each song: Map song id → { arrangements, sources }. */
export async function songOptions(store, catalog, orgId, songIds) {
  const [arrangements, sources] = [await arrangementsOf(store, orgId, songIds), await catalog.sourcesBySong(songIds)];
  return new Map(songIds.map((id) => [id, {
    arrangements: arrangements.filter((a) => a.song_id === id).map(({ id: aid, name, own }) => ({ id: aid, name, own })),
    sources: (sources.get(id) || []).map(sourceDto),
  }]));
}

/**
 * Slides for one song: `item` { song_id, arrangement_id?, source_id?, script? },
 * from global + this org's lyrics only. `hymns`: slideHymns() (hymnals.js).
 */
export async function songSlides(store, orgId, item, hymns = new Map()) {
  const open = songOpen('s', [orgId]);
  const song = await store.get(`SELECT s.id, s.title, s.language, s.org_id FROM songs s WHERE s.id = ? AND (s.org_id IS NULL OR s.org_id = ?) AND ${open.sql}`, [item.song_id, orgId, ...open.params]);
  if (!song) return { title: '', slides: [], source: null, hasTimings: false };
  // Sections: this church's row wins over the global one for the same label.
  const rows = await store.all('SELECT language, label, lines, org_id FROM song_sections WHERE song_id = ? AND (org_id IS NULL OR org_id = ?)', [song.id, orgId]);
  const lang = rows.some((x) => x.language === song.language) ? song.language : rows[0]?.language;
  const byLabel = new Map();
  for (const x of rows.filter((x) => x.language === lang)) if (!byLabel.has(x.label) || x.org_id) byLabel.set(x.label, x);
  const sections = [...byLabel.values()].sort(bySection).map((x) => ({ label: x.label, lines: splitLines(x.lines) }));

  // Arrangement: the item's, else the church's own sung order (it comes with its
  // lyrics), else the hymn's recording order. A church's other arrangements are
  // used only where a setlist item picks them.
  const arrangements = await arrangementsOf(store, orgId, [song.id]);
  const arr = arrangements.find((a) => a.id === item.arrangement_id)
    || arrangements.find((a) => a.own && a.name === DEFAULT)
    || arrangements.find((a) => !a.own && a.name === 'Recording')
    || arrangements.find((a) => !a.own)
    || arrangements[0];
  const known = new Set(sections.map((s) => s.label));
  let order = (arr?.section_order ?? []).filter((l) => known.has(l));
  if (!order.length) order = sections.map((s) => s.label);

  // Source: the item's, else the native recording, else a YouTube video.
  const sources = await store.all("SELECT id, source, track_id, youtube_video_id FROM song_sources WHERE song_id = ? AND available = 1 ORDER BY source, id", [song.id]);
  const src = sources.find((x) => x.id === item.source_id) || sources.find((x) => x.source === 'ainos') || sources.find((x) => x.source === 'youtube') || null;
  const source = !src ? null : src.source === 'ainos' ? { type: 'track', trackId: src.track_id } : { type: 'youtube', videoId: src.youtube_video_id };

  // Timings for that one recording: this church's, else global.
  let timings = null;
  if (src) {
    const trows = await store.all('SELECT timings, offset_ms, org_id, arrangement_id FROM lyric_timings WHERE source_id = ? AND language = ? AND (org_id IS NULL OR org_id = ?)', [src.id, lang, orgId]);
    const pick = trows.sort((a, b) => Number(!!b.org_id) - Number(!!a.org_id) || Number(b.arrangement_id === arr?.id) - Number(a.arrangement_id === arr?.id))[0];
    const list = pick ? parseJson(pick.timings, null) : null;
    if (Array.isArray(list) && list.length) timings = list.map((x) => ({ ...x, ms: Number(x.ms) + Number(pick.offset_ms || 0) }));
  }
  const hymn = hymns.get(song.id);
  const hymnNumber = hymn?.number ?? null;
  // Nepali words in the script picked for this item. With both, each line has
  // its Roman line under it, so a slide holds fewer lines.
  const script = lang === 'ne' ? item.script : null;
  const slides = toSlides(sections, order, { maxLines: script === 'both' ? 3 : 4, timings }).map((s) => {
    const shown = inScript(s.lines, script);
    return shown.roman ? { ...s, lines: shown.lines, roman: shown.roman } : { ...s, lines: shown.lines };
  });
  // Times from another order of the sections would jump back and forth: the operator steps by hand then.
  const times = slides.map((s) => s.startMs).filter((ms) => ms !== undefined);
  const timed = times.length > 0 && times.every((ms, i) => i === 0 || ms > times[i - 1]);
  if (!timed) for (const s of slides) delete s.startMs;
  const title = script === 'roman' ? inScript([song.title], 'roman').lines[0] : song.title;
  const titleRoman = script === 'both' ? inScript([song.title], 'both').roman?.[0] ?? null : null;
  // A hymnal's credit (e.g. its license's required attribution) goes on the title slide.
  return { title, ...(titleRoman ? { titleRoman } : {}), hymnNumber, ...(hymn?.credit ? { credit: hymn.credit } : {}), script, slides, source, hasTimings: timed };
}

/** Drop the church's timings of a song that point at a line its words no longer have. → how many went */
async function dropStaleTimings(t, orgId, songId, language, lineCount) {
  let removed = 0;
  const timed = await t.all(`SELECT lt.id, lt.timings FROM lyric_timings lt JOIN song_sources ss ON ss.id = lt.source_id
    WHERE ss.song_id = ? AND lt.language = ? AND lt.org_id = ?`, [songId, language, orgId]);
  for (const row of timed) {
    const list = parseJson(row.timings, null);
    const fits = Array.isArray(list) && list.every((x) => x && lineCount.has(x.label) && Number(x.line) < lineCount.get(x.label));
    if (!fits) { await t.run('DELETE FROM lyric_timings WHERE id = ? AND org_id = ?', [row.id, orgId]); removed++; }
  }
  return removed;
}

async function insertSections(t, songId, orgId, language, sections) {
  for (const s of sections) {
    await t.run('INSERT INTO song_sections (id, song_id, language, label, lines, folded, org_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [randomId(), songId, language, s.label, s.lines.join('\n'), sectionText(s.lines), orgId]);
  }
}

const languageParam = (v, fallback) => (v == null || v === '' ? fallback : oneOf(v, SONG_LANGUAGES, { name: 'language' }));
/** A CCLI song number: digits, or none. */
function ccliParam(v) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !/^\d{1,10}$/.test(v.trim())) throw bad('ccli_number must be digits');
  return v.trim();
}

/** @param {object} ctx { r, store, auth, catalog, … } (see server/app.js) */
export function register({ r, store, auth, catalog }) {
  const editLimit = (user) => rateLimit(store, `${limitKey(user)}:org-song-edit`, { limit: 200, windowSec: 3600, message: 'Too many changes, try again later' });

  // ---------------- the list ----------------
  // The songs a setlist can use: global songs with global lyrics (the hymns),
  // global songs this church has pasted lyrics for, and the church's own songs.
  r.get('/api/orgs/:orgId/songs', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.view');
    const open = songOpen('s', [m.org_id]);
    const rows = await store.all(`SELECT s.id, s.title, s.artist, s.language, s.org_id, s.ccli_number,
        EXISTS (SELECT 1 FROM song_sections x WHERE x.song_id = s.id AND x.org_id = ?) AS own_lyrics,
        EXISTS (SELECT 1 FROM song_arrangements a WHERE a.song_id = s.id AND a.org_id = ?) AS own_order
      FROM songs s
      WHERE (s.org_id = ? OR (s.org_id IS NULL AND EXISTS (SELECT 1 FROM song_sections x WHERE x.song_id = s.id AND (x.org_id IS NULL OR x.org_id = ?)))) AND ${open.sql}
      ORDER BY CASE WHEN s.org_id IS NULL THEN 1 ELSE 0 END, s.id LIMIT 4000`, [m.org_id, m.org_id, m.org_id, m.org_id, ...open.params]);
    // Each song's number in the church's hymnal, so the song search finds "123" (spec 5.8).
    const numbers = await hymnNumbers(store, (await orgHymnal(store, m.org))?.id);
    const yes = (v) => v === true || Number(v) === 1;
    sendJson(res, 200, rows.map((x) => ({
      id: x.id, title: x.title, artist: x.artist, language: x.language, org_song: x.org_id !== null, hymn_number: numbers.get(x.id) ?? null,
      own_lyrics: yes(x.own_lyrics), own_order: yes(x.own_order), ccli_number: x.ccli_number ?? null,
    })).sort((a, b) => Number(b.org_song) - Number(a.org_song) || a.title.localeCompare(b.title)));
  }));

  // ---------------- one song ----------------
  async function songDto(orgId, id) {
    const song = await songRow(store, orgId, id);
    const sections = await store.all('SELECT language, label, lines, org_id FROM song_sections WHERE song_id = ? AND (org_id IS NULL OR org_id = ?)', [song.id, orgId]);
    const arrangements = await arrangementsOf(store, orgId, [song.id]);
    const sources = (await catalog.sourcesBySong([song.id])).get(song.id) || [];
    const { n } = await store.get(`SELECT COUNT(*) AS n FROM setlist_items i JOIN setlists s ON s.id = i.setlist_id WHERE i.song_id = ? AND s.org_id = ?`, [song.id, orgId]);
    const hymnal = await hymnalOf(store, orgId, song);
    return {
      id: song.id, title: song.title, artist: song.artist, language: song.language, ccli_number: song.ccli_number ?? null, org_song: song.org_id !== null,
      hymnal: hymnal.place,
      can_edit_song: song.org_id !== null && !hymnal.locked, can_edit_lyrics: !hymnal.locked,
      sections: sections.map((x) => ({ language: x.language, label: x.label, lines: splitLines(x.lines), own: x.org_id !== null }))
        .sort((a, b) => Number(b.own) - Number(a.own) || a.language.localeCompare(b.language) || bySection(a, b)),
      arrangements: arrangements.map(arrangementDto),
      sources: sources.map(sourceDto),
      uses: Number(n),
      attribution: await songAttribution(store, song.id, [orgId]), // its book, number, writers and rights (server/attribution.js)
    };
  }

  r.get('/api/orgs/:orgId/songs/:songId', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'org.view');
    sendJson(res, 200, await songDto(m.org_id, params.songId));
  }));

  // One song's slides, to present it without a setlist (spec 6.2). An
  // arrangement or recording the church can't use falls back to the usual one.
  r.get('/api/orgs/:orgId/songs/:songId/slides', auth(async ({ res, user, params, query }) => {
    const m = await requireRole(store, user, params.orgId, 'projection.run');
    const song = await songRow(store, m.org_id, params.songId);
    const item = {
      song_id: song.id, arrangement_id: optionalId(query.get('arrangement'), 'arrangement'), source_id: optionalId(query.get('source'), 'source'),
      script: query.get('script') ? oneOf(query.get('script'), SCRIPTS, { name: 'script' }) : null,
    };
    sendJson(res, 200, { item: { id: song.id, kind: 'song', ...(await songSlides(store, m.org_id, item, await slideHymns(store, m.org))) } });
  }));

  r.post('/api/orgs/:orgId/songs', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'song.edit');
    const body = await readJson(req);
    const title = str(body.title, { name: 'title', min: 1, max: 120 });
    const artist = body.artist == null ? '' : str(body.artist, { name: 'artist', max: 120 });
    const language = languageParam(body.language, m.org.default_language);
    const ccli = ccliParam(body.ccli_number);
    await rateLimit(store, `${limitKey(user)}:org-song`, { limit: 60, windowSec: 3600, message: 'Too many songs added, try again later' });
    const { sections, arrangement } = checkedLyrics(body.text);
    const songId = randomId();
    const arrangementId = randomId();
    await orgTx(store, user, m.org_id, 'song.edit', async (t) => {
      const { n } = await t.get('SELECT COUNT(*) AS n FROM songs WHERE org_id = ?', [m.org_id]);
      if (Number(n) >= LIMITS.songsPerOrg) throw new HttpError(409, `A church can keep at most ${LIMITS.songsPerOrg} songs`, 'limit_reached');
      const now = Date.now();
      await t.run('INSERT INTO songs (id, title, artist, language, ccli_number, public_domain, org_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?)',
        [songId, title, artist, language, ccli, m.org_id, user.id, now, now]);
      await insertSections(t, songId, m.org_id, language, sections);
      await t.run('INSERT INTO song_arrangements (id, song_id, org_id, name, section_order) VALUES (?, ?, ?, ?, ?)',
        [arrangementId, songId, m.org_id, DEFAULT, JSON.stringify(arrangement)]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'song.create', targetType: 'song', targetId: songId,
        details: { title, sections: sections.map((s) => s.label), arrangement } });
    });
    sendJson(res, 201, { id: songId, title, artist, language, ccli_number: ccli, org_song: true, arrangement_id: arrangementId, sections, arrangement });
  }));

  /** One of the church's own songs (not a catalog song, not its hymnal's), or 404 / 409. */
  async function ownSong(q, orgId, id) {
    const song = await songRow(q, orgId, id);
    if (song.org_id === null) throw new HttpError(403, 'Only a church’s own songs can be changed', 'not_own_song');
    await assertNotHymnal(q, orgId, song);
    return song;
  }

  r.patch('/api/orgs/:orgId/songs/:songId', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'song.edit');
    const body = await readJson(req);
    const set = {};
    if ('title' in body) set.title = str(body.title, { name: 'title', min: 1, max: 120 });
    if ('artist' in body) set.artist = body.artist == null ? '' : str(body.artist, { name: 'artist', max: 120 });
    if ('ccli_number' in body) set.ccli_number = ccliParam(body.ccli_number);
    if ('language' in body) set.language = oneOf(body.language, SONG_LANGUAGES, { name: 'language' });
    const cols = Object.keys(set);
    if (!cols.length) throw bad('Nothing to change: send title, artist, ccli_number or language');
    await editLimit(user);
    await orgTx(store, user, m.org_id, 'song.edit', async (t) => {
      const song = await ownSong(t, m.org_id, params.songId);
      await t.run(`UPDATE songs SET ${cols.map((c) => `${c} = ?`).join(', ')}, updated_at = ? WHERE id = ? AND org_id = ?`,
        [...cols.map((c) => set[c]), Date.now(), song.id, m.org_id]);
      // A corrected language takes the words and their timings with it, unless
      // the song already has words in that language.
      if (set.language && set.language !== song.language) {
        const { n } = await t.get('SELECT COUNT(*) AS n FROM song_sections WHERE song_id = ? AND org_id = ? AND language = ?', [song.id, m.org_id, set.language]);
        if (!Number(n)) {
          await t.run('UPDATE song_sections SET language = ? WHERE song_id = ? AND org_id = ? AND language = ?', [set.language, song.id, m.org_id, song.language]);
          await t.run('UPDATE lyric_timings SET language = ? WHERE org_id = ? AND language = ? AND source_id IN (SELECT id FROM song_sources WHERE song_id = ?)', [set.language, m.org_id, song.language, song.id]);
        }
      }
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'song.update', targetType: 'song', targetId: song.id,
        details: { before: Object.fromEntries(['title', ...cols].map((c) => [c, song[c] ?? null])), after: set } });
    });
    sendJson(res, 200, await songDto(m.org_id, params.songId));
  }));

  // Removing a church's own song also takes it out of the church's setlists
  // (the page says how many before it asks).
  r.delete('/api/orgs/:orgId/songs/:songId', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'song.edit');
    await editLimit(user);
    let removed = 0;
    await orgTx(store, user, m.org_id, 'song.edit', async (t) => {
      const song = await ownSong(t, m.org_id, params.songId);
      removed = (await t.run('DELETE FROM setlist_items WHERE song_id = ? AND setlist_id IN (SELECT id FROM setlists WHERE org_id = ?)', [song.id, m.org_id])).changes;
      await t.run('DELETE FROM lyric_timings WHERE source_id IN (SELECT id FROM song_sources WHERE song_id = ?)', [song.id]);
      for (const table of ['song_sections', 'song_arrangements', 'song_sources', 'song_aliases', 'song_themes', 'song_scripture']) {
        await t.run(`DELETE FROM ${table} WHERE song_id = ?`, [song.id]);
      }
      await t.run("DELETE FROM search_index WHERE kind = 'song' AND ref_id = ?", [song.id]);
      await t.run('DELETE FROM songs WHERE id = ? AND org_id = ?', [song.id, m.org_id]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'song.delete', targetType: 'song', targetId: song.id, details: { title: song.title, setlist_items: Number(removed) } });
    });
    sendJson(res, 200, { ok: true, setlist_items: Number(removed) });
  }));

  // ---------------- lyrics ----------------
  // A church's own lyrics for a song already in the catalog (a YouTube song,
  // or its own words for a hymn): private to the church, they replace the
  // church's earlier lyrics for that language and are what tap-to-sync then
  // times (spec 4.1: the song can be global while its lyrics are a church's).
  // The church's timings for that language stay only where every line they
  // time still exists.
  r.put('/api/orgs/:orgId/songs/:songId/lyrics', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'song.edit');
    const { language: songLanguage } = await songRow(store, m.org_id, params.songId);
    const body = await readJson(req);
    const language = languageParam(body.language, songLanguage);
    await rateLimit(store, `${limitKey(user)}:org-lyrics`, { limit: 60, windowSec: 3600, message: 'Too many lyrics saved, try again later' });
    const { sections, arrangement } = checkedLyrics(body.text);
    let timingsRemoved = 0;
    await orgTx(store, user, m.org_id, 'song.edit', async (t) => {
      const song = await songRow(t, m.org_id, params.songId);
      await assertNotHymnal(t, m.org_id, song);
      const before = await t.all('SELECT label FROM song_sections WHERE song_id = ? AND language = ? AND org_id = ?', [song.id, language, m.org_id]);
      await t.run('DELETE FROM song_sections WHERE song_id = ? AND language = ? AND org_id = ?', [song.id, language, m.org_id]);
      await insertSections(t, song.id, m.org_id, language, sections);
      // The church's sung order: its "Default" arrangement, which keeps its id, so a setlist item that picked it
      // still has it. Words in another language than the one on the slides leave it alone.
      const shown = language === song.language || !(await t.get('SELECT 1 AS x FROM song_sections WHERE song_id = ? AND language = ? AND (org_id IS NULL OR org_id = ?) LIMIT 1', [song.id, song.language, m.org_id]));
      if (shown) {
        const order = JSON.stringify(arrangement);
        const { changes } = await t.run('UPDATE song_arrangements SET section_order = ? WHERE song_id = ? AND org_id = ? AND name = ?', [order, song.id, m.org_id, DEFAULT]);
        if (!changes) await t.run('INSERT INTO song_arrangements (id, song_id, org_id, name, section_order) VALUES (?, ?, ?, ?, ?)', [randomId(), song.id, m.org_id, DEFAULT, order]);
      }
      // Timings that point at a line the new lyrics no longer have would show the wrong words: drop them.
      timingsRemoved = await dropStaleTimings(t, m.org_id, song.id, language, new Map(sections.map((s) => [s.label, s.lines.length])));
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'song.lyrics.replace', targetType: 'song', targetId: song.id,
        details: { title: song.title, language, before: before.map((x) => x.label), sections: sections.map((s) => s.label), arrangement, timings_removed: timingsRemoved } });
    });
    sendJson(res, 200, { song_id: params.songId, language, sections, arrangement, timings_removed: timingsRemoved });
  }));

  // Back to the shared words of a catalog song: the church's own lyrics for
  // one language go. A church's own song has no others to go back to.
  r.delete('/api/orgs/:orgId/songs/:songId/lyrics', auth(async ({ res, user, params, query }) => {
    const m = await requireRole(store, user, params.orgId, 'song.edit');
    const song = await songRow(store, m.org_id, params.songId);
    if (song.org_id !== null) throw new HttpError(409, 'A church’s own song needs its lyrics: change them, or delete the song', 'own_song_lyrics');
    const language = languageParam(query.get('language'), song.language);
    await editLimit(user);
    let timingsRemoved = 0;
    await orgTx(store, user, m.org_id, 'song.edit', async (t) => {
      const before = await t.all('SELECT label FROM song_sections WHERE song_id = ? AND language = ? AND org_id = ?', [song.id, language, m.org_id]);
      if (!before.length) throw notFound('Your church has no lyrics of its own for this song');
      await t.run('DELETE FROM song_sections WHERE song_id = ? AND language = ? AND org_id = ?', [song.id, language, m.org_id]);
      const { n } = await t.get('SELECT COUNT(*) AS n FROM song_sections WHERE song_id = ? AND org_id = ?', [song.id, m.org_id]);
      if (!Number(n) || language === song.language) await dropArrangements(t, m.org_id, await t.all('SELECT id FROM song_arrangements WHERE song_id = ? AND org_id = ? AND name = ?', [song.id, m.org_id, DEFAULT]));
      const shared = await t.all('SELECT label, lines FROM song_sections WHERE song_id = ? AND language = ? AND org_id IS NULL', [song.id, language]);
      timingsRemoved = await dropStaleTimings(t, m.org_id, song.id, language, new Map(shared.map((x) => [x.label, splitLines(x.lines).length])));
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'song.lyrics.delete', targetType: 'song', targetId: song.id,
        details: { title: song.title, language, before: before.map((x) => x.label), timings_removed: timingsRemoved } });
    });
    sendJson(res, 200, { ...(await songDto(m.org_id, song.id)), timings_removed: timingsRemoved });
  }));

  // ---------------- arrangements (spec 4.1) ----------------
  // A named order of a song's sections ("Verses 1, 2 and 4"), kept for this
  // church and picked per setlist item. Catalog songs and own songs alike.
  const nameParam = (v) => {
    const name = str(v, { name: 'name', min: 1, max: 40 });
    if (name.toLowerCase() === DEFAULT.toLowerCase()) throw new HttpError(409, 'That name is taken', 'name_taken');
    return name;
  };
  async function orderParam(q, orgId, songId, v) {
    if (!Array.isArray(v) || !v.length || v.length > LIMITS.arrangementLength) throw bad(`section_order must list 1 to ${LIMITS.arrangementLength} sections`);
    if (v.some((l) => typeof l !== 'string' || !SECTION_LABEL.test(l))) throw bad('section_order has a label that isn’t a section');
    const known = new Set((await q.all('SELECT DISTINCT label FROM song_sections WHERE song_id = ? AND (org_id IS NULL OR org_id = ?)', [songId, orgId])).map((x) => x.label));
    const missing = v.find((l) => !known.has(l));
    if (missing) throw bad(`This song has no section ${missing}`);
    return v;
  }
  /** One of the church's arrangements of a song, or 404. */
  async function arrangementRow(q, orgId, songId, id) {
    const row = await q.get('SELECT id, name, section_order FROM song_arrangements WHERE id = ? AND song_id = ? AND org_id = ?', [idParam(id, 'Arrangement not found'), songId, orgId]);
    if (!row) throw notFound('Arrangement not found');
    return row;
  }
  /** Delete arrangements; setlist items and timings that used them fall back to the default order. */
  async function dropArrangements(t, orgId, rows) {
    for (const { id } of rows) {
      await t.run('UPDATE setlist_items SET arrangement_id = NULL WHERE arrangement_id = ? AND setlist_id IN (SELECT id FROM setlists WHERE org_id = ?)', [id, orgId]);
      await t.run('UPDATE lyric_timings SET arrangement_id = NULL WHERE arrangement_id = ? AND org_id = ?', [id, orgId]);
      await t.run('DELETE FROM song_arrangements WHERE id = ? AND org_id = ?', [id, orgId]);
    }
  }
  /** The church's names for a song's arrangements, checked under the org's lock: 409 when `name` is one of the others'. */
  async function assertNameFree(t, orgId, songId, name, exceptId = null) {
    const rows = await t.all('SELECT id, name FROM song_arrangements WHERE song_id = ? AND org_id = ?', [songId, orgId]);
    if (rows.some((x) => x.id !== exceptId && x.name.toLowerCase() === name.toLowerCase())) throw new HttpError(409, 'That name is taken', 'name_taken');
    return rows.length;
  }
  const arrangementOf = async (orgId, songId, id) => arrangementDto((await arrangementsOf(store, orgId, [songId])).find((a) => a.id === id));

  r.post('/api/orgs/:orgId/songs/:songId/arrangements', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'song.edit');
    const song = await songRow(store, m.org_id, params.songId);
    const body = await readJson(req);
    const name = nameParam(body.name);
    await editLimit(user);
    const id = randomId();
    await orgTx(store, user, m.org_id, 'song.edit', async (t) => {
      const order = await orderParam(t, m.org_id, song.id, body.section_order);
      const count = await assertNameFree(t, m.org_id, song.id, name);
      if (count >= LIMITS.arrangementsPerSong) throw new HttpError(409, `A song can have at most ${LIMITS.arrangementsPerSong} arrangements`, 'limit_reached');
      await t.run('INSERT INTO song_arrangements (id, song_id, org_id, name, section_order) VALUES (?, ?, ?, ?, ?)', [id, song.id, m.org_id, name, JSON.stringify(order)]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'arrangement.create', targetType: 'arrangement', targetId: id, details: { name, title: song.title, section_order: order } });
    });
    sendJson(res, 201, await arrangementOf(m.org_id, song.id, id));
  }));

  r.patch('/api/orgs/:orgId/songs/:songId/arrangements/:id', auth(async ({ req, res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'song.edit');
    const song = await songRow(store, m.org_id, params.songId);
    const body = await readJson(req);
    if (!('name' in body) && !('section_order' in body)) throw bad('Nothing to change: send name or section_order');
    const name = 'name' in body ? str(body.name, { name: 'name', min: 1, max: 40 }) : null;
    await editLimit(user);
    await orgTx(store, user, m.org_id, 'song.edit', async (t) => {
      const row = await arrangementRow(t, m.org_id, song.id, params.id);
      const set = {};
      if (name !== null && name !== row.name) {
        if (row.name === DEFAULT) throw new HttpError(409, 'The default order keeps its name', 'default_arrangement');
        set.name = nameParam(name);
        await assertNameFree(t, m.org_id, song.id, set.name, row.id);
      }
      if ('section_order' in body) set.section_order = JSON.stringify(await orderParam(t, m.org_id, song.id, body.section_order));
      const cols = Object.keys(set);
      if (!cols.length) return;
      await t.run(`UPDATE song_arrangements SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ? AND org_id = ?`, [...cols.map((c) => set[c]), row.id, m.org_id]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'arrangement.update', targetType: 'arrangement', targetId: row.id,
        details: { name: set.name ?? row.name, title: song.title, was: { name: row.name, section_order: parseJson(row.section_order, []) }, section_order: body.section_order ?? null } });
    });
    sendJson(res, 200, await arrangementOf(m.org_id, song.id, params.id));
  }));

  r.delete('/api/orgs/:orgId/songs/:songId/arrangements/:id', auth(async ({ res, user, params }) => {
    const m = await requireRole(store, user, params.orgId, 'song.edit');
    const song = await songRow(store, m.org_id, params.songId);
    await editLimit(user);
    await orgTx(store, user, m.org_id, 'song.edit', async (t) => {
      const row = await arrangementRow(t, m.org_id, song.id, params.id);
      if (row.name === DEFAULT) throw new HttpError(409, 'The default order can’t be deleted', 'default_arrangement');
      await dropArrangements(t, m.org_id, [row]);
      await audit(t, { orgId: m.org_id, userId: user.id, action: 'arrangement.delete', targetType: 'arrangement', targetId: row.id, details: { name: row.name, title: song.title } });
    });
    sendJson(res, 200, { ok: true });
  }));
}
