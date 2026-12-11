// A hymn's credits: the book it comes from and its number there, who wrote and
// who translated its words, who holds them, and whether Ainos may show them.
// They are stored on the song (songs.hymnal_source … scripture_reference),
// written by the hymnal importer (server/hymnal-import.js), and shown under the
// words by the attribution footer (public/js/hymn-attribution.js).
//
// Every column is optional, so older rows and songs from elsewhere keep NULLs
// and get their defaults here, when read: a hymn that came with a hymnal and
// has no status of its own is "committee_attributed", a song marked
// public_domain is "public_domain", and a song with nothing to credit (a
// YouTube song, a church's own song, Ainos's own recordings) gets none.
import { visibleTo, hymnalCredit } from './hymnals.js';

// pending_permission: imported before its rights are cleared, so its words are
// shown to catalog admins in admin mode only (server/hymnals.js cleared()),
// until an admin sets another status.
export const COPYRIGHT_STATUSES = Object.freeze(['public_domain', 'committee_attributed', 'licensed', 'restricted', 'pending_permission']);
export const PENDING = 'pending_permission';
export const HYMN_CATEGORIES = Object.freeze(['bhajan', 'korus', 'scripture']);
/** The book a hymn in a hymnal file comes from, unless the file says otherwise. */
export const DEFAULT_HYMNAL_SOURCE = 'Nepali Christiya Bhajan';
/** A hymn whose writer or rights holder isn't known is credited to the hymnal's committee. */
export const DEFAULT_COPYRIGHT_STATUS = 'committee_attributed';
export const DEFAULT_CATEGORY = 'bhajan';
/** The songs columns that hold a hymn's credits, in the order the importer writes them. */
export const ATTRIBUTION_FIELDS = Object.freeze(['hymnal_source', 'hymn_number', 'category', 'lyricist', 'translator', 'copyright_status', 'copyright_holder', 'scripture_reference']);

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * One song's credits with the defaults filled in, or null when there is
 * nothing to credit.
 * row: the song's ATTRIBUTION_FIELDS plus artist and public_domain.
 * entry: its place in a hymnal the reader may open, or null:
 *   { hymnal_id, number, name, credit, license, license_url }.
 * → { hymnal_source, hymn_number, category, lyricist, translator,
 *     copyright_status, copyright_holder, scripture_reference,
 *     hymnal: { id, number } | null, credit: { text, license, url } | null }
 */
export function attribution(row, entry = null) {
  if (!row) return null;
  const status = clean(row.copyright_status)
    || (Number(row.public_domain) === 1 ? 'public_domain' : entry ? DEFAULT_COPYRIGHT_STATUS : null);
  const out = {
    hymnal_source: clean(row.hymnal_source) ?? clean(entry?.name),
    hymn_number: clean(row.hymn_number) ?? (entry ? String(entry.number) : null),
    category: clean(row.category) ?? (entry ? DEFAULT_CATEGORY : null),
    // Hymns imported before these columns kept their writer as the artist.
    lyricist: clean(row.lyricist) ?? (entry ? clean(row.artist) : null),
    translator: clean(row.translator),
    copyright_status: status,
    copyright_holder: clean(row.copyright_holder),
    scripture_reference: clean(row.scripture_reference),
    hymnal: entry ? { id: entry.hymnal_id, number: Number(entry.number) } : null,
    credit: entry ? hymnalCredit(entry) : null,
  };
  return Object.entries(out).some(([k, v]) => v !== null && k !== 'category') ? out : null;
}

const SONG_COLUMNS = ['artist', 'public_domain', ...ATTRIBUTION_FIELDS].map((c) => `s.${c}`).join(', ');

/**
 * A song's credits for someone who belongs to these churches. Its book and
 * number come from a hymnal they may open: `prefer` (a hymnal id, e.g. the
 * hymnbook page being read) first, then by name. null for an unknown song.
 * admin: a catalog admin in admin mode, who may open hymnals awaiting permission.
 */
export async function songAttribution(store, songId, orgIds, { prefer = null, admin = false } = {}) {
  const row = await store.get(`SELECT ${SONG_COLUMNS} FROM songs s WHERE s.id = ?`, [songId]);
  if (!row) return null;
  const v = visibleTo(orgIds, { admin });
  const entry = await store.get(`SELECT e.hymnal_id, e.number, h.name, h.credit, h.license, h.license_url
    FROM hymnal_entries e JOIN hymnals h ON h.id = e.hymnal_id
    WHERE e.song_id = ? AND ${v.sql}
    ORDER BY CASE WHEN e.hymnal_id = ? THEN 0 ELSE 1 END, h.name, e.number LIMIT 1`, [songId, ...v.params, prefer ?? '']);
  return attribution(row, entry || null);
}
