// Numbered hymnals (spec 5.8). A church can project from one numbered hymnal,
// e.g. a Nepali church hymnal, and find its songs by number. The app ships with
// no hymnal content: a hymnal is added only after its publisher gives
// permission, and stays hidden until permission_note records that permission.

import { inList } from './store.js';

/** SQL condition: hymnal h is usable by the church bound to the next parameter. */
const VISIBLE = "h.permission_note IS NOT NULL AND trim(h.permission_note) <> '' AND (h.org_id IS NULL OR h.org_id = ?)";

/** Hymnals this church may use, by name. */
export async function visibleHymnals(store, orgId) {
  const rows = await store.all(`SELECT h.id, h.name, h.language, (SELECT count(*) FROM hymnal_entries e JOIN songs s ON s.id = e.song_id WHERE e.hymnal_id = h.id AND ${cleared('s')}) AS entries
    FROM hymnals h WHERE ${VISIBLE}`, [orgId]);
  return rows.map((r) => ({ id: r.id, name: r.name, language: r.language, entries: Number(r.entries) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The hymnal a church has picked, or null when it has none or may no longer use it. */
export async function orgHymnal(store, org) {
  if (!org?.hymnal_id) return null;
  const row = await store.get(`SELECT h.id, h.name, h.language FROM hymnals h WHERE h.id = ? AND ${VISIBLE}`, [org.hymnal_id, org.id]);
  return row ? { id: row.id, name: row.name, language: row.language } : null;
}

/** Map of song id → hymn number in that hymnal. */
export async function hymnNumbers(store, hymnalId) {
  if (!hymnalId) return new Map();
  const rows = await store.all('SELECT song_id, number FROM hymnal_entries WHERE hymnal_id = ?', [hymnalId]);
  const out = new Map();
  for (const r of rows) if (!out.has(r.song_id) || Number(r.number) < out.get(r.song_id)) out.set(r.song_id, Number(r.number));
  return out;
}

/**
 * SQL condition: hymnal h is usable by a user who belongs to these churches.
 * admin: a catalog admin in admin mode (server/admin.js) also sees global
 * hymnals still waiting for their permission note, to review them; never
 * another church's.
 */
export function visibleTo(orgIds, { admin = false } = {}) {
  const orgs = orgIds.length ? ` OR h.org_id IN (${inList(orgIds)})` : '';
  const permitted = admin ? '' : "h.permission_note IS NOT NULL AND trim(h.permission_note) <> '' AND ";
  return { sql: `${permitted}(h.org_id IS NULL${orgs})`, params: orgIds };
}

/**
 * EXCLUDE_RESTRICTED_LYRICS: songs whose copyright_status is 'restricted'
 * (words whose rights aren't cleared yet, e.g. a translation of a modern
 * worship song) are hidden wherever songOpen applies, until their status
 * changes. On unless the variable is 0, false, no or off (e.g. to review them
 * locally). Read on every query, so a test can switch it.
 */
export const restrictedHidden = () => !/^(0|false|no|off)$/i.test(String(process.env.EXCLUDE_RESTRICTED_LYRICS ?? '').trim());

/**
 * SQL condition: song `s` may be shown as far as its rights go. A song
 * pending_permission is never shown, whatever the setting; a restricted one is
 * hidden while EXCLUDE_RESTRICTED_LYRICS is on. admin: a catalog admin in
 * admin mode (server/admin.js), who sees both, to review them. Only the
 * hymnbook's own routes pass it; songOpen never does, so playing, presenting,
 * search and setlists stay closed to pending songs, admins included.
 */
export const cleared = (s, { admin = false } = {}) => {
  if (admin) return '1 = 1';
  const held = restrictedHidden() ? "'restricted', 'pending_permission'" : "'pending_permission'";
  return `(${s}.copyright_status IS NULL OR ${s}.copyright_status NOT IN (${held}))`;
};

/**
 * SQL condition: song `s` (an alias of songs) may be shown to these churches'
 * people as far as hymnals go. A hymn that came with a hymnal (not public
 * domain) is shown only while one of its hymnals is open to them, so taking
 * back a hymnal's permission hides its words everywhere. Ainos's public-domain
 * hymns don't depend on a hymnal; a church's own song only on that church's own.
 * A song marked restricted is hidden too (see restrictedHidden).
 */
export function songOpen(s, orgIds) {
  const v = visibleTo(orgIds);
  return {
    sql: `((${s}.public_domain = 1
      OR NOT EXISTS (SELECT 1 FROM hymnal_entries e JOIN hymnals h ON h.id = e.hymnal_id WHERE e.song_id = ${s}.id AND (${s}.org_id IS NULL OR h.org_id = ${s}.org_id))
      OR EXISTS (SELECT 1 FROM hymnal_entries e JOIN hymnals h ON h.id = e.hymnal_id WHERE e.song_id = ${s}.id AND ${v.sql}))
      AND ${cleared(s)})`,
    params: v.params,
  };
}

/**
 * Hymnals a listener may open in the hymnbook: global ones, and their own
 * churches'; one with no hymn they may read is left out. admin (admin mode):
 * also hymnals awaiting permission, each with how many of its hymns are
 * pending and whether it has its permission note (public).
 */
export async function userHymnals(store, orgIds, { admin = false } = {}) {
  const v = visibleTo(orgIds, { admin });
  const extra = admin ? `, (SELECT count(*) FROM hymnal_entries e JOIN songs s ON s.id = e.song_id WHERE e.hymnal_id = h.id AND s.copyright_status = 'pending_permission') AS pending,
    h.permission_note` : '';
  const rows = await store.all(`SELECT h.id, h.name, h.language, (SELECT count(*) FROM hymnal_entries e JOIN songs s ON s.id = e.song_id WHERE e.hymnal_id = h.id AND ${cleared('s', { admin })}) AS entries${extra}
    FROM hymnals h WHERE ${v.sql}`, v.params);
  return rows.filter((r) => admin || Number(r.entries) > 0)
    .map((r) => ({ id: r.id, name: r.name, language: r.language, entries: Number(r.entries), ...(admin ? { pending: Number(r.pending), public: !!r.permission_note?.trim() } : {}) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * The attribution shown with a hymnal's hymns (its credit line and license,
 * e.g. a Creative Commons license's required notice), or null without one.
 * → { text, license, url }
 */
export const hymnalCredit = (row) => (row?.credit ? { text: row.credit, license: row.license || null, url: row.license_url || null } : null);

/** One hymnal a listener may open, or null. admin (admin mode): also one awaiting permission, saying whether it is public. */
export async function userHymnal(store, orgIds, hymnalId, { admin = false } = {}) {
  if (typeof hymnalId !== 'string' || !hymnalId || hymnalId.length > 64) return null;
  const v = visibleTo(orgIds, { admin });
  const row = await store.get(`SELECT h.id, h.name, h.language, h.credit, h.license, h.license_url, h.permission_note, h.org_id FROM hymnals h WHERE h.id = ? AND ${v.sql}`, [hymnalId, ...v.params]);
  if (!row) return null;
  const out = { id: row.id, name: row.name, language: row.language, credit: hymnalCredit(row) };
  // global: the catalog's own (admins may make it public or private), not a church's.
  return admin ? { ...out, public: !!row.permission_note?.trim(), global: row.org_id === null } : out;
}

/**
 * A hymnal's hymns in number order: [{ number, song_id, title }]. admin
 * (admin mode): pending and restricted hymns too, each with its status.
 */
export async function hymnalEntries(store, hymnalId, { admin = false } = {}) {
  const rows = await store.all(`SELECT e.number, e.song_id, s.title, s.copyright_status FROM hymnal_entries e JOIN songs s ON s.id = e.song_id
    WHERE e.hymnal_id = ? AND ${cleared('s', { admin })} ORDER BY e.number`, [hymnalId]);
  return rows.map((r) => ({ number: Number(r.number), song_id: r.song_id, title: r.title, ...(admin ? { status: r.copyright_status || null } : {}) }));
}

/**
 * Each hymn's number and its hymnal's credit, for a church's slides: its picked
 * hymnal first, then any other hymnal it may use (by name), so a hymn added
 * from the hymnbook says "Hymn 12" and carries its credit even before the
 * church picks a hymnal. → Map song id → { number, credit }
 */
export async function slideHymns(store, org) {
  const picked = await orgHymnal(store, org);
  const hymnals = (await visibleHymnals(store, org.id)).sort((a, b) => Number(b.id === picked?.id) - Number(a.id === picked?.id));
  const out = new Map();
  for (const h of hymnals) {
    const row = await store.get('SELECT credit, license, license_url FROM hymnals WHERE id = ?', [h.id]);
    const credit = hymnalCredit(row);
    for (const [songId, number] of await hymnNumbers(store, h.id)) if (!out.has(songId)) out.set(songId, { number, credit });
  }
  return out;
}
