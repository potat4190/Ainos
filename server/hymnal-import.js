// Loading a numbered hymnal (spec 5.8) from a file, e.g. the Nepali church
// hymnal once its publisher has given permission. The app ships with no
// hymnal content: the owner runs scripts/import-hymnal.js with the file, and
// the permission note it must carry is what makes the hymnal visible.
//
// File (JSON):
//   { "name": "…", "language": "ne", "permission": "who granted it, when, terms",
//     "credit": "the attribution shown with every hymn (who holds the words)",
//     "license": "optional, e.g. CC BY-NC-ND 4.0", "license_url": "optional https link",
//     "id": "optional-stable-id",
//     "hymnal_source": "optional, the book its hymns come from (default Nepali Christiya Bhajan)",
//     "category": "optional, bhajan (default), korus or scripture: for every hymn that doesn't say",
//     "hymns": [ { "number": 1, "title": "…", "author": "optional", "lyrics": "पद १\n…\n\nटेक\n…" } ] }
// Each hymn may also carry its credits (server/attribution.js), all optional:
//   "hymnal_source", "hymn_number" (as printed in the book's index; default its
//   number), "category", "lyricist" ("author" is the same, kept for older
//   files), "translator", "copyright_holder", "scripture_reference" (e.g.
//   "Matt. 6:9-13" or "मत्ती ६:९-१३"), and "copyright_status": public_domain,
//   committee_attributed (default), licensed, restricted (kept out of sight
//   until cleared while EXCLUDE_RESTRICTED_LYRICS is on; see hymnals.js), or
//   pending_permission (shown to catalog admins in admin mode only, until an
//   admin sets another status). A file-level "copyright_status" is the
//   default for hymns that don't set one. A file whose every hymn is
//   pending_permission may leave out "permission": its hymnal then stays
//   hidden from listeners even once hymns are cleared, until it is imported
//   again with its permission note.
// "lyrics" is paste text, read by the same parser as a church's pasted lyrics
// (public/js/lyrics-parse.js): blank lines between sections, labels such as
// "पद १", "Verse 2", "टेक" or "कोरस". Roman (English-letter) words are made
// from the Devanagari when shown (public/js/translit.js), so none are stored.
//
// Importing again updates the same hymnal: hymns keep their song ids (derived
// from the hymnal and the number), their words are replaced, and numbers no
// longer in the file are removed with their songs.
import { parseLyrics } from '../public/js/lyrics-parse.js';
import { SECTION_LABEL } from './songs.js';
import { SONG_LANGUAGES } from './languages.js';
import { seededId, mulberry32, hashSeed, randomId, sectionText } from './util.js';
import { str } from './validate.js';
import { audit } from './audit.js';
import { inList } from './store.js';
import { ATTRIBUTION_FIELDS, COPYRIGHT_STATUSES, HYMN_CATEGORIES, DEFAULT_HYMNAL_SOURCE, DEFAULT_COPYRIGHT_STATUS, DEFAULT_CATEGORY, PENDING } from './attribution.js';

export const HYMNAL_LIMITS = Object.freeze({ hymns: 3000, number: 9999, title: 200, sections: 30, linesPerSection: 16, charsPerLine: 160, arrangement: 100, lyricsChars: 20_000 });

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const derivedId = (seed) => seededId(mulberry32(hashSeed(seed)));
/** The song id of hymn `number` in hymnal `hymnalId`: the same on every import. */
export const hymnSongId = (hymnalId, number) => derivedId(`hymnal:${hymnalId}:${number}`);

export class HymnalFileError extends Error {
  constructor(problems) {
    super(`The hymnal file has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n- ${problems.slice(0, 50).join('\n- ')}${problems.length > 50 ? `\n- … and ${problems.length - 50} more` : ''}`);
    this.problems = problems;
  }
}

/** An https link (the license's), or a problem recorded and null. */
function httpsLink(value, problems) {
  let url = null;
  try { url = typeof value === 'string' && value.length <= 300 ? new URL(value) : null; } catch { url = null; }
  if (!url || url.protocol !== 'https:' || url.username || url.password) { problems.push('license_url: an https:// link, at most 300 characters'); return null; }
  return url.href;
}

/** A string through validate.js's str(), or a problem recorded and null. */
function text(value, opts, problems, where) {
  try { return str(value, opts); } catch (err) { problems.push(`${where}: ${err.message}`); return null; }
}

/** The longest each credit may be, in characters. */
const CREDIT_MAX = Object.freeze({ hymnal_source: 120, hymn_number: 16, lyricist: 120, translator: 120, copyright_holder: 200, scripture_reference: 120 });

/**
 * One hymn's credits (server/attribution.js), defaults filled in, problems
 * recorded. → an object keyed by ATTRIBUTION_FIELDS (null where not given).
 */
function hymnCredits(h, { number, author, fileSource, fileCategory, fileStatus }, problems, where) {
  const given = (v) => v != null && v !== '';
  // Blank text counts as not given, so the default applies.
  const optional = (key, value = h[key]) => (given(value) ? text(value, { name: key, max: CREDIT_MAX[key] }, problems, where) || null : null);
  const category = given(h.category) ? h.category : fileCategory;
  const status = given(h.copyright_status) ? h.copyright_status : fileStatus;
  if (!HYMN_CATEGORIES.includes(category)) problems.push(`${where}: category must be one of ${HYMN_CATEGORIES.join(', ')}`);
  if (!COPYRIGHT_STATUSES.includes(status)) problems.push(`${where}: copyright_status must be one of ${COPYRIGHT_STATUSES.join(', ')}`);
  const printed = typeof h.hymn_number === 'number' && Number.isFinite(h.hymn_number) ? String(h.hymn_number) : h.hymn_number;
  return {
    hymnal_source: optional('hymnal_source') ?? fileSource,
    hymn_number: optional('hymn_number', printed) ?? String(number),
    category,
    // "author" (older files) is the lyricist when no lyricist is named.
    lyricist: optional('lyricist') ?? (author || null),
    translator: optional('translator'),
    copyright_status: status,
    copyright_holder: optional('copyright_holder'),
    scripture_reference: optional('scripture_reference'),
  };
}

/**
 * Check a hymnal file's contents without touching the database.
 * → { hymnal: { id?, name, language, permission, credit, license, licenseUrl }, hymns: [{ number, title, author, credits, sections, arrangement }], problems: [] }
 *   credits: the hymn's ATTRIBUTION_FIELDS (server/attribution.js), defaults filled in.
 */
export function checkHymnal(data, { orgId = null } = {}) {
  const problems = [];
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { hymnal: null, hymns: [], problems: ['The file must hold one JSON object'] };
  const name = text(data.name, { name: 'name', min: 1, max: 120 }, problems, 'name');
  const language = data.language == null ? 'ne' : data.language;
  if (!SONG_LANGUAGES.includes(language)) problems.push(`language: must be one of ${SONG_LANGUAGES.join(', ')}`);
  // Without a permission note the hymnal is never public: allowed only for a
  // file whose every hymn is pending_permission (checked once they are read).
  const permissionGiven = data.permission != null && data.permission !== '';
  const permissionHelp = 'permission (who gave permission to use this hymnal, when, and any terms)';
  const permission = permissionGiven ? text(data.permission, { name: 'permission', min: 1, max: 1000, multiline: true }, problems, permissionHelp) : null;
  // Shown under every hymn and on its title slide (e.g. a Creative Commons
  // license's required attribution), so a hymnal can't go in without it.
  const credit = text(data.credit, { name: 'credit', min: 1, max: 300 }, problems, 'credit (the line shown with every hymn: who holds the words, e.g. the copyright notice)');
  const license = data.license == null || data.license === '' ? null : text(data.license, { name: 'license', max: 60 }, problems, 'license');
  const licenseUrl = data.license_url == null || data.license_url === '' ? null : httpsLink(data.license_url, problems);
  if (licenseUrl && !license && !problems.some((p) => p.startsWith('license'))) problems.push('license: name the license that license_url links to');
  if (data.id != null && !(typeof data.id === 'string' && ID.test(data.id))) problems.push('id: letters, digits, - and _ only, at most 64');
  const id = typeof data.id === 'string' && ID.test(data.id) ? data.id : name ? derivedId(`hymnal:${orgId ?? ''}:${name}`) : null;
  // Defaults for every hymn's credits that the hymn doesn't set itself.
  const fileSource = data.hymnal_source == null || data.hymnal_source === '' ? DEFAULT_HYMNAL_SOURCE
    : text(data.hymnal_source, { name: 'hymnal_source', min: 1, max: CREDIT_MAX.hymnal_source }, problems, 'hymnal_source');
  const fileCategory = data.category == null || data.category === '' ? DEFAULT_CATEGORY : data.category;
  if (!HYMN_CATEGORIES.includes(fileCategory)) problems.push(`category: one of ${HYMN_CATEGORIES.join(', ')}`);
  const fileStatus = data.copyright_status == null || data.copyright_status === '' ? DEFAULT_COPYRIGHT_STATUS : data.copyright_status;
  if (!COPYRIGHT_STATUSES.includes(fileStatus)) problems.push(`copyright_status: one of ${COPYRIGHT_STATUSES.join(', ')}`);

  const list = Array.isArray(data.hymns) ? data.hymns : null;
  if (!list || !list.length) problems.push('hymns: a list of at least one hymn');
  else if (list.length > HYMNAL_LIMITS.hymns) problems.push(`hymns: at most ${HYMNAL_LIMITS.hymns}`);
  const seen = new Set();
  const hymns = [];
  for (const [i, h] of (list || []).slice(0, HYMNAL_LIMITS.hymns).entries()) {
    const where = `hymns[${i}]${h && Number.isSafeInteger(h.number) ? ` (number ${h.number})` : ''}`;
    if (!h || typeof h !== 'object') { problems.push(`${where}: must be an object`); continue; }
    const number = h.number;
    if (!Number.isSafeInteger(number) || number < 1 || number > HYMNAL_LIMITS.number) { problems.push(`${where}: number must be a whole number from 1 to ${HYMNAL_LIMITS.number}`); continue; }
    if (seen.has(number)) { problems.push(`${where}: number ${number} appears twice`); continue; }
    seen.add(number);
    const start = problems.length;
    const title = text(h.title, { name: 'title', min: 1, max: HYMNAL_LIMITS.title }, problems, where);
    const author = h.author == null || h.author === '' ? '' : text(h.author, { name: 'author', max: 120 }, problems, where);
    const lyrics = text(h.lyrics, { name: 'lyrics', min: 1, max: HYMNAL_LIMITS.lyricsChars, multiline: true }, problems, where);
    const credits = hymnCredits(h, { number, author, fileSource, fileCategory, fileStatus }, problems, where);
    if (problems.length > start) continue;
    const { sections, arrangement } = parseLyrics(lyrics);
    const before = problems.length;
    if (!sections.length) problems.push(`${where}: no words found in lyrics`);
    if (sections.length > HYMNAL_LIMITS.sections) problems.push(`${where}: at most ${HYMNAL_LIMITS.sections} sections`);
    for (const s of sections) {
      if (!SECTION_LABEL.test(s.label)) problems.push(`${where}: section ${s.label}: at most 9 verses, and labels like V1, C, B`);
      if (s.lines.length > HYMNAL_LIMITS.linesPerSection) problems.push(`${where}: section ${s.label} has more than ${HYMNAL_LIMITS.linesPerSection} lines (a blank line splits it)`);
      if (s.lines.some((l) => [...l].length > HYMNAL_LIMITS.charsPerLine)) problems.push(`${where}: section ${s.label} has a line over ${HYMNAL_LIMITS.charsPerLine} characters`);
    }
    if (arrangement.length > HYMNAL_LIMITS.arrangement) problems.push(`${where}: the sections repeat too many times`);
    if (problems.length > before) continue;
    hymns.push({ number, title, author, credits, sections: sections.map((s) => ({ label: s.label, lines: s.lines })), arrangement });
  }
  if (!permissionGiven) {
    const allPending = list?.length > 0 && list.every((h) => (h?.copyright_status == null || h.copyright_status === '' ? fileStatus : h.copyright_status) === PENDING);
    if (!allPending) problems.push(`${permissionHelp}: required unless every hymn is ${PENDING} (admin-only until cleared)`);
  }
  return { hymnal: { id, name, language, permission, credit, license, licenseUrl }, hymns, problems };
}

/**
 * Write a checked hymnal in one transaction. orgId set = that church's own
 * hymnal (its songs are the church's); null = every church may use it.
 * keepStatus: hymns already imported keep the copyright_status they have
 * (e.g. what admins cleared in admin mode); new hymns take the file's. A file
 * without a permission note then also leaves the hymnal's note, and the credit
 * of a hymnal made public in admin mode, as they are (publishHymnal).
 * Without it, a hymn already restricted stays restricted all the same: only
 * admin mode lifts that.
 * publish: a hymnal that is already there but hidden (never made public, or
 * hidden again, e.g. a takedown) takes the file's permission note only with
 * this (the CLI's --permission); otherwise it stays hidden (heldHidden), and
 * its hymns pending permission stay pending whatever the file says: the
 * file's clearances come with its note, and making the hymnal public in admin
 * mode (publishHymnal) is where they're cleared.
 * → { id, name, hymns, added, updated, removed, pending, keptRestricted, wasPublic, isPublic, heldHidden }
 */
export async function importHymnal(store, data, { orgId = null, now = Date.now(), keepStatus = false, publish = false } = {}) {
  const { hymnal, hymns, problems } = checkHymnal(data, { orgId });
  if (problems.length) throw new HymnalFileError(problems);
  if (orgId !== null && !(await store.get('SELECT id FROM orgs WHERE id = ?', [orgId]))) throw new HymnalFileError([`No church with id ${orgId}`]);
  let added = 0;
  let pending = 0;
  let updated = 0;
  let removed = 0;
  let keptRestricted = 0;
  let wasPublic = false;
  let heldHidden = false;
  let isPublic = false;
  await store.tx(async (t) => {
    const existing = await t.get('SELECT id, org_id, permission_note FROM hymnals WHERE id = ?', [hymnal.id]);
    if (existing && existing.org_id !== orgId) throw new HymnalFileError([`Hymnal ${hymnal.id} belongs to ${existing.org_id ? 'a church' : 'every church'}; import it the same way, or give the file another id`]);
    wasPublic = !!existing?.permission_note?.trim();
    // A hidden hymnal isn't made public again by the note in a file (it may have been taken down).
    heldHidden = !!(existing && !wasPublic && hymnal.permission && !publish);
    if (heldHidden) {
      await t.run('UPDATE hymnals SET name = ?, language = ?, license = ?, license_url = ?, credit = ? WHERE id = ?',
        [hymnal.name, hymnal.language, hymnal.license, hymnal.licenseUrl, hymnal.credit, hymnal.id]);
    } else if (existing && keepStatus && !hymnal.permission) {
      // What admins decided in admin mode stays: the permission note and the
      // credit they gave when making the hymnal public (publishHymnal).
      await t.run('UPDATE hymnals SET name = ?, language = ?, license = ?, license_url = ?, credit = CASE WHEN permission_note IS NULL THEN ? ELSE credit END WHERE id = ?',
        [hymnal.name, hymnal.language, hymnal.license, hymnal.licenseUrl, hymnal.credit, hymnal.id]);
    } else if (existing) {
      await t.run('UPDATE hymnals SET name = ?, language = ?, permission_note = ?, permission_at = ?, credit = ?, license = ?, license_url = ? WHERE id = ?',
        [hymnal.name, hymnal.language, hymnal.permission, now, hymnal.credit, hymnal.license, hymnal.licenseUrl, hymnal.id]);
    } else {
      await t.run('INSERT INTO hymnals (id, name, language, permission_note, permission_at, credit, license, license_url, org_id, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)',
        [hymnal.id, hymnal.name, hymnal.language, hymnal.permission, now, hymnal.credit, hymnal.license, hymnal.licenseUrl, orgId, now]);
    }

    // Numbers no longer in the file go, with the songs this hymnal made for them.
    const keep = new Set(hymns.map((h) => h.number));
    const old = (await t.all('SELECT number, song_id FROM hymnal_entries WHERE hymnal_id = ?', [hymnal.id])).filter((e) => !keep.has(Number(e.number)));
    for (const e of old) {
      await t.run('DELETE FROM hymnal_entries WHERE hymnal_id = ? AND number = ?', [hymnal.id, e.number]);
      if (e.song_id === hymnSongId(hymnal.id, Number(e.number))) await t.run('DELETE FROM songs WHERE id = ?', [e.song_id]);
      removed++;
    }

    const own = orgId === null ? { sql: 'org_id IS NULL', params: [] } : { sql: 'org_id = ?', params: [orgId] };
    const ids = hymns.map((h) => hymnSongId(hymnal.id, h.number));
    const have = new Map(); // song id → its copyright_status now
    for (let i = 0; i < ids.length; i += 500) {
      const part = ids.slice(i, i + 500);
      for (const r of await t.all(`SELECT id, copyright_status FROM songs WHERE id IN (${inList(part)})`, part)) have.set(r.id, r.copyright_status);
    }
    const creditCols = ATTRIBUTION_FIELDS.join(', ');
    for (const h of hymns) {
      const songId = hymnSongId(hymnal.id, h.number);
      // The song's byline: the file's author, else its lyricist.
      const artist = h.author || h.credits.lyricist || '';
      const credits = ATTRIBUTION_FIELDS.map((c) => h.credits[c]);
      if (have.has(songId)) {
        const was = have.get(songId);
        const stays = keepStatus
          || (was === 'restricted' && h.credits.copyright_status !== 'restricted')
          || (heldHidden && was === PENDING);
        if (!keepStatus && was === 'restricted' && h.credits.copyright_status !== 'restricted') keptRestricted++;
        const fields = stays ? ATTRIBUTION_FIELDS.filter((c) => c !== 'copyright_status') : ATTRIBUTION_FIELDS;
        await t.run(`UPDATE songs SET title = ?, artist = ?, language = ?, org_id = ?, updated_at = ?, ${fields.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
          [h.title, artist, hymnal.language, orgId, now, ...fields.map((c) => h.credits[c]), songId]);
        // The hymnal's own rows only: a church's lyrics and arrangements of its hymns stay.
        await t.run(`DELETE FROM song_sections WHERE song_id = ? AND ${own.sql}`, [songId, ...own.params]);
        updated++;
      } else {
        await t.run(`INSERT INTO songs (id, title, artist, language, ccli_number, public_domain, org_id, created_by, created_at, updated_at, ${creditCols})
          VALUES (?, ?, ?, ?, NULL, 0, ?, NULL, ?, ?, ${ATTRIBUTION_FIELDS.map(() => '?').join(', ')})`,
        [songId, h.title, artist, hymnal.language, orgId, now, now, ...credits]);
        added++;
      }
      for (const s of h.sections) {
        await t.run('INSERT INTO song_sections (id, song_id, language, label, lines, folded, org_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
          [randomId(), songId, hymnal.language, s.label, s.lines.join('\n'), sectionText(s.lines), orgId]);
      }
      // The sung order keeps its id, so a setlist item that picked it still has it.
      const order = JSON.stringify(h.arrangement);
      const { changes } = await t.run(`UPDATE song_arrangements SET section_order = ? WHERE song_id = ? AND name = 'Default' AND ${own.sql}`, [order, songId, ...own.params]);
      if (!changes) await t.run('INSERT INTO song_arrangements (id, song_id, org_id, name, section_order) VALUES (?, ?, ?, ?, ?)', [randomId(), songId, orgId, 'Default', order]);
      await t.run('DELETE FROM hymnal_entries WHERE hymnal_id = ? AND number = ?', [hymnal.id, h.number]);
      await t.run('INSERT INTO hymnal_entries (hymnal_id, number, song_id) VALUES (?, ?, ?)', [hymnal.id, h.number, songId]);
    }
    pending = Number((await t.get(`SELECT count(*) AS n FROM hymnal_entries e JOIN songs s ON s.id = e.song_id
      WHERE e.hymnal_id = ? AND s.copyright_status = ?`, [hymnal.id, PENDING])).n);
    isPublic = heldHidden ? false : keepStatus && !hymnal.permission ? wasPublic : !!hymnal.permission;
    // permission: the file's note was applied; is_public: the hymnal is public after this import
    // (a kept note included), so a hidden book made public again by an import shows as such.
    await audit(t, { orgId, action: 'hymnal.import', targetType: 'hymnal', targetId: hymnal.id,
      details: { name: hymnal.name, license: hymnal.license, permission: !!hymnal.permission && !heldHidden, held_hidden: heldHidden, was_public: wasPublic, is_public: isPublic, hymns: hymns.length, added, updated, removed, pending, kept_restricted: keptRestricted, keep_status: keepStatus }, now });
  });
  return { id: hymnal.id, name: hymnal.name, hymns: hymns.length, added, updated, removed, pending, keptRestricted, wasPublic, isPublic, heldHidden };
}

/** The rights statuses a hymnal's held hymns may take when it is made public. */
export const PUBLISH_STATUSES = Object.freeze(['committee_attributed', 'public_domain', 'licensed']);
export const PUBLISH_LIMITS = Object.freeze({ permission: 1000, credit: 300 });

/**
 * Make a global hymnal public once its permission is given: record the
 * permission note (who gave it, when, on what terms; never shown, kept as the
 * record) and the credit line shown with every hymn, and move its hymns that
 * are awaiting permission to `status` (restricted hymns stay restricted). One
 * transaction, audited. A church's own hymnal isn't the catalog's to change.
 * → { id, name, published } (how many hymns left pending_permission), or null for no such global hymnal.
 */
export async function publishHymnal(store, hymnalId, { permission, credit, status = 'committee_attributed', userId = null, now = Date.now() }) {
  if (!PUBLISH_STATUSES.includes(status)) throw new Error(`status must be one of ${PUBLISH_STATUSES.join(', ')}`);
  let out = null;
  await store.tx(async (t) => {
    const row = await t.get('SELECT id, name, permission_note, credit FROM hymnals WHERE id = ? AND org_id IS NULL', [hymnalId]);
    if (!row) return;
    const { changes } = await t.run(`UPDATE songs SET copyright_status = ?, updated_at = ? WHERE org_id IS NULL AND copyright_status = ?
      AND id IN (SELECT song_id FROM hymnal_entries WHERE hymnal_id = ?)`, [status, now, PENDING, row.id]);
    await t.run('UPDATE hymnals SET permission_note = ?, permission_at = ?, credit = ? WHERE id = ?', [permission, now, credit, row.id]);
    await audit(t, { userId, action: 'hymnal.publish', targetType: 'hymnal', targetId: row.id,
      details: { name: row.name, status, published: Number(changes) || 0, was_public: !!row.permission_note?.trim(), credit_changed: row.credit !== credit }, now });
    out = { id: row.id, name: row.name, published: Number(changes) || 0 };
  });
  return out;
}

/**
 * Take a global hymnal back out of sight: its permission note is cleared,
 * which alone hides every hymn that came with it (server/hymnals.js
 * songOpen), wherever its words were shown. Statuses stay as they are, so
 * publishing again needs only the note. → { id, name } or null.
 */
export async function unpublishHymnal(store, hymnalId, { userId = null, now = Date.now() } = {}) {
  let out = null;
  await store.tx(async (t) => {
    const row = await t.get('SELECT id, name, permission_note FROM hymnals WHERE id = ? AND org_id IS NULL', [hymnalId]);
    if (!row) return;
    await t.run('UPDATE hymnals SET permission_note = NULL, permission_at = ? WHERE id = ?', [now, row.id]);
    await audit(t, { userId, action: 'hymnal.unpublish', targetType: 'hymnal', targetId: row.id, details: { name: row.name, was_public: !!row.permission_note?.trim() }, now });
    out = { id: row.id, name: row.name };
  });
  return out;
}

/**
 * Remove a hymnal and the songs it made, e.g. when its permission ends.
 * Setlists that used its hymns keep their items, shown as missing songs.
 */
export async function removeHymnal(store, hymnalId, { now = Date.now() } = {}) {
  let songs = 0;
  let name = null;
  await store.tx(async (t) => {
    const row = await t.get('SELECT id, name, org_id FROM hymnals WHERE id = ?', [hymnalId]);
    if (!row) throw new HymnalFileError([`No hymnal with id ${hymnalId}`]);
    name = row.name;
    for (const e of await t.all('SELECT number, song_id FROM hymnal_entries WHERE hymnal_id = ?', [row.id])) {
      if (e.song_id === hymnSongId(row.id, Number(e.number))) { await t.run('DELETE FROM songs WHERE id = ?', [e.song_id]); songs++; }
    }
    await t.run('DELETE FROM hymnal_entries WHERE hymnal_id = ?', [row.id]);
    await t.run('UPDATE orgs SET hymnal_id = NULL WHERE hymnal_id = ?', [row.id]);
    await t.run('DELETE FROM hymnals WHERE id = ?', [row.id]);
    await audit(t, { orgId: row.org_id, action: 'hymnal.remove', targetType: 'hymnal', targetId: row.id, details: { name: row.name, songs }, now });
  });
  return { id: hymnalId, name, songs };
}
