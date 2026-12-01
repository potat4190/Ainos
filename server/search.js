// Search beyond titles (AINOS-SPEC.md 3.3 path A): songs found by a line of
// their words, a Bible reference ("psalm 23"), a theme ("advent") or a hymn
// number, plus the songs search_index doesn't hold: hymns, and the songs a
// church added itself.
//
// The catalog's own search (titles, artists, aliases) is unchanged and comes
// first; this adds to it. Nobody finds what they may not read: lyrics and songs
// are global or belong to a church of the user's, and a hymnal's hymns need
// that hymnal to be open to them (server/hymnals.js).
import { words, searchScore } from './catalog.js';
import { inList } from './store.js';
import { fold, sectionText } from './util.js';
import { memberOrgIds } from './orgs.js';
import { visibleTo, songOpen } from './hymnals.js';
import { THEMES, THEME_WORDS } from './songs.js';
import { splitLines } from './church-common.js';
import { parseReference, referenceName, overlaps } from '../public/js/bible-ref.js';
import { parseHymnNumber } from '../public/js/hymn-number.js';
import { hasDevanagari, romanize } from '../public/js/translit.js';

const MAX_TERMS = 8;
const MIN_LETTERS = 3; // shorter queries would match words in every song
const MAX_ROWS = 400; // lyric sections looked at for one query
const MAX_TITLES = 8000; // hymns and church songs whose titles are looked at
const MAX_LOADED = 80; // of the songs found, how many are looked at closely
const MAX_SONGS = 8; // songs added to the ones found by title
const MAX_SONGBOOK = 12;

// A title as it may be typed: itself, and a Nepali one in Roman letters too. Kept, since
// every search looks at the same ones.
const typedTitles = new Map();
function typedTitle(title) {
  if (!hasDevanagari(title)) return title;
  if (!typedTitles.has(title)) {
    if (typedTitles.size >= 20_000) typedTitles.clear();
    typedTitles.set(title, `${title} ${romanize(title)}`);
  }
  return typedTitles.get(title);
}

/**
 * How well a section's lines answer the query: 3 when they hold its words one
 * after the other, 2 when one line holds them all, 1 when the section does,
 * 0 otherwise. `line` is the line to show.
 */
export function lyricMatch(terms, lines) {
  const none = { rank: 0, line: '' };
  if (!terms.length) return none;
  let best = none;
  // Nepali lines are read in Devanagari and in Roman letters; the line itself is shown.
  const spellings = [lines, ...(lines.some(hasDevanagari) ? [lines.map(romanize)] : [])];
  for (const spelling of spellings) {
    const byLine = spelling.map(words);
    const all = byLine.flatMap((ws, i) => ws.map((w) => ({ w, i })));
    const has = (ws, term) => ws.some((w) => w.startsWith(term));
    const at = all.findIndex((_, k) => terms.every((term, j) => {
      const w = all[k + j]?.w;
      return w !== undefined && (j === terms.length - 1 ? w.startsWith(term) : w === term); // the last word may be half typed
    }));
    if (at >= 0) return { rank: 3, line: lines[all[at].i] };
    const one = byLine.findIndex((ws) => terms.every((term) => has(ws, term)));
    if (one >= 0 && best.rank < 2) best = { rank: 2, line: lines[one] };
    if (best.rank < 1 && terms.every((term) => byLine.some((ws) => has(ws, term)))) {
      const first = byLine.findIndex((ws) => has(ws, terms[0]));
      best = { rank: 1, line: lines[first] };
    }
  }
  return best;
}

const NOT_A_THEME = new Set(['song', 'songs', 'hymn', 'hymns', 'theme', 'themes']);

/** The themes a query names: "advent", "Thanksgiving", "Christmas songs", "क्रिसमस", or the start of one. */
export function queryThemes(q) {
  const plain = (s) => words(s.replace(/['’]/g, '')); // "Lord's Supper" is listed as "lords supper"
  const key = plain(q).filter((w) => !NOT_A_THEME.has(w)).join(' ');
  if ([...key].length < MIN_LETTERS) return [];
  // Half typed is enough, but not a whole word of a longer name: "holy" isn't "holy spirit".
  const starts = (w) => w === key || ([...key].length > MIN_LETTERS && w.startsWith(key) && w[key.length] !== ' ');
  return THEMES.filter((theme) => [theme, ...(THEME_WORDS[theme] || [])].some((w) => starts(plain(w).join(' '))));
}

/** SQL condition: `column` is empty (global) or one of these churches. */
function globalOr(column, orgIds) {
  return orgIds.length ? { sql: `(${column} IS NULL OR ${column} IN (${inList(orgIds)}))`, params: orgIds } : { sql: `${column} IS NULL`, params: [] };
}

/** @param {object} deps store, catalog (server/catalog.js) */
export function createSearch({ store, catalog }) {
  /** Songs whose words hold every term. */
  async function byLyrics(terms, orgIds) {
    if ([...terms.join('')].length < MIN_LETTERS) return [];
    const section = globalOr('x.org_id', orgIds);
    const song = globalOr('s.org_id', orgIds);
    const open = songOpen('s', orgIds);
    const rows = await store.all(`SELECT x.song_id, x.lines, x.org_id FROM song_sections x JOIN songs s ON s.id = x.song_id
      WHERE ${section.sql} AND ${song.sql} AND ${open.sql} AND ${terms.map(() => 'x.folded LIKE ?').join(' AND ')}
      ORDER BY CASE WHEN x.folded LIKE ? THEN 0 ELSE 1 END, x.song_id, x.id LIMIT ${MAX_ROWS}`, // the words one after the other come first
    [...section.params, ...song.params, ...open.params, ...terms.map((w) => `% ${w}%`), `% ${terms.join(' ')}%`]);
    const out = [];
    for (const r of rows) {
      const { rank, line } = lyricMatch(terms, splitLines(r.lines));
      if (rank) out.push({ song_id: r.song_id, org_id: r.org_id, score: [0, 10, 20, 40][rank], match: { kind: 'lyrics', text: line.slice(0, 160) } });
    }
    return out;
  }

  /** Songs whose Scripture shares a verse with the reference the query is. */
  async function byScripture(q) {
    const ref = parseReference(q);
    if (!ref) return [];
    const [book, chapter] = ref.split('.');
    const rows = await store.all('SELECT song_id, usfm_ref, position FROM song_scripture WHERE usfm_ref = ? OR usfm_ref LIKE ? ORDER BY position, song_id',
      [`${book}.${chapter}`, `${book}.${chapter}.%`]); // a reference holds no LIKE wildcards
    return rows.filter((r) => overlaps(r.usfm_ref, ref))
      .map((r) => ({ song_id: r.song_id, score: 50 - Math.min(9, Number(r.position)), match: { kind: 'scripture', text: referenceName(r.usfm_ref) } }));
  }

  async function byTheme(q) {
    const themes = queryThemes(q);
    if (!themes.length) return [];
    const rows = await store.all(`SELECT song_id, theme FROM song_themes WHERE theme IN (${inList(themes)}) ORDER BY song_id, theme`, themes);
    return rows.map((r) => ({ song_id: r.song_id, score: 30, match: { kind: 'theme', text: r.theme } }));
  }

  /** Titles of the songs search_index doesn't hold: hymns, and the churches' own songs. */
  async function byTitle(terms, orgIds) {
    const own = orgIds.length ? `s.org_id IN (${inList(orgIds)}) OR ` : '';
    const open = songOpen('s', orgIds);
    // Compared here, not in SQL, which can't fold accents or write Nepali in Roman letters.
    const rows = await store.all(`SELECT s.id, s.title, s.artist FROM songs s
      WHERE (${own}(s.org_id IS NULL AND EXISTS (SELECT 1 FROM hymnal_entries e WHERE e.song_id = s.id))) AND ${open.sql} ORDER BY s.id LIMIT ${MAX_TITLES}`,
    [...orgIds, ...open.params]);
    return rows.map((r) => ({ song_id: r.id, score: searchScore(terms, typedTitle(r.title), r.artist), match: null }))
      .filter((x) => x.score > 0).map((x) => ({ ...x, score: 60 + x.score }));
  }

  /** The hymns with the number the query is ("123", "#123", "hymn 123", "भजन १२३"). */
  async function byNumber(q, orgIds) {
    const number = parseHymnNumber(q);
    if (!number) return [];
    const v = visibleTo(orgIds);
    const rows = await store.all(`SELECT e.song_id FROM hymnal_entries e JOIN hymnals h ON h.id = e.hymnal_id WHERE e.number = ? AND ${v.sql}`, [number, ...v.params]);
    return rows.map((r) => ({ song_id: r.song_id, score: 1000, match: null }));
  }

  /** Where these songs are in the hymnals the user may open: song id → { id, name, number }. */
  async function hymnalPlaces(songIds, orgIds) {
    const v = visibleTo(orgIds);
    const rows = await store.all(`SELECT e.song_id, e.number, h.id, h.name FROM hymnal_entries e JOIN hymnals h ON h.id = e.hymnal_id
      WHERE e.song_id IN (${inList(songIds)}) AND ${v.sql} ORDER BY h.name, e.number`, [...songIds, ...v.params]);
    const out = new Map();
    for (const r of rows) if (!out.has(r.song_id)) out.set(r.song_id, { id: r.id, name: r.name, number: Number(r.number) });
    return out;
  }

  /**
   * The catalog's search results, plus:
   *   songs.items   songs found another way follow the ones found by title, each with
   *                 match: { kind: 'lyrics' | 'scripture' | 'theme', text }, and a hymn with a
   *                 recording with hymnal: { id, name, number }
   *   songbook      { items } songs to read and sing that have no recording here:
   *                 hymns and the user's churches' songs, each with hymnal: { id, name, number }
   *                 and org: { id, name } (both may be null) and the same match (null: by title or number)
   */
  async function search(q, user) {
    const base = await catalog.search(q);
    const terms = words(q.normalize('NFKC')).slice(0, MAX_TERMS); // repeats kept: a line may sing "holy holy holy"
    base.songbook = { items: [] };
    if (!terms.length) return base;
    const orgIds = await memberOrgIds(store, user);
    const found = (await Promise.all([byNumber(q, orgIds), byTitle(terms, orgIds), byScripture(q), byLyrics(terms, orgIds), byTheme(q)])).flat();

    // One entry per song: its best match.
    const taken = new Set(base.songs.items.map((s) => s.id));
    const best = new Map();
    for (const f of found) {
      if (!taken.has(f.song_id) && !(best.get(f.song_id)?.score >= f.score)) best.set(f.song_id, f);
    }
    if (!best.size) return base;
    const top = [...best.values()].sort((a, b) => b.score - a.score).slice(0, MAX_LOADED);
    const ids = top.map((f) => f.song_id);
    const song = globalOr('s.org_id', orgIds);
    const open = songOpen('s', orgIds);
    const [rows, places, sources] = await Promise.all([
      store.all(`SELECT s.id, s.title, s.artist, s.language, s.org_id FROM songs s WHERE s.id IN (${inList(ids)}) AND ${song.sql} AND ${open.sql}`, [...ids, ...song.params, ...open.params]),
      hymnalPlaces(ids, orgIds),
      catalog.sourcesBySong(ids),
    ]);
    const byId = new Map(rows.map((r) => [r.id, r]));

    const title = (f) => byId.get(f.song_id)?.title ?? '';
    const ranked = top.sort((a, b) => b.score - a.score || title(a).localeCompare(title(b)));
    const songs = [];
    const songbook = [];
    for (const f of ranked) {
      const s = byId.get(f.song_id);
      const place = places.get(f.song_id);
      if (!s) continue; // not the user's to see
      if (s.org_id === null && sources.get(s.id)?.length) {
        if (songs.length < MAX_SONGS) songs.push({ ...catalog.songSummary(s, sources.get(s.id)), ...(f.match && { match: f.match }), ...(place && { hymnal: place }) });
      } else if (songbook.length < MAX_SONGBOOK) {
        songbook.push({ id: s.id, name: s.title, artist: { name: s.artist }, language: s.language, match: f.match, hymnal: place ?? null, org_id: s.org_id ?? f.org_id ?? null });
      }
    }
    const orgs = [...new Set(songbook.map((s) => s.org_id).filter(Boolean))];
    const names = new Map(orgs.length ? (await store.all(`SELECT id, name FROM orgs WHERE id IN (${inList(orgs)})`, orgs)).map((o) => [o.id, o]) : []);
    base.songs.items.push(...songs);
    base.songbook.items = songbook.map(({ org_id, ...s }) => ({ ...s, org: names.has(org_id) ? { id: org_id, name: names.get(org_id).name } : null }));
    return base;
  }

  /** Rewrite folded words stored by older versions (they don't start with a space). */
  async function foldSections() {
    const rows = await store.all("SELECT id, lines, folded FROM song_sections WHERE folded NOT LIKE ' %' LIMIT 5000");
    for (const r of rows) await store.run('UPDATE song_sections SET folded = ? WHERE id = ? AND folded = ?', [sectionText(splitLines(r.lines)), r.id, r.folded]);
    return rows.length;
  }

  return { search, foldSections };
}
