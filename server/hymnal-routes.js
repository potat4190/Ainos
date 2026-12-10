// Hymnbook routes: the numbered hymnals a listener may open (spec 5.8), and one
// hymn by its number with its words and any way to listen to it. A hymnal is
// shown only once its permission is recorded (server/hymnals.js); a church's
// own hymnal only to its members. Registered by createApp (server/app.js).
//
// Hymns awaiting permission (copyright_status pending_permission) are only
// ever read here, and only by a catalog admin in admin mode (server/admin.js):
// everyone else, admins outside admin mode included, gets the same answers as
// if they weren't there (a 404, or a list without them). Admin mode can also
// change a catalog hymn's status, so a hymn can go public once it is cleared.
import { HttpError, sendJson, readJson } from './http.js';
import { memberOrgIds } from './orgs.js';
import { int, oneOf, str } from './validate.js';
import { publishHymnal, unpublishHymnal, PUBLISH_STATUSES, PUBLISH_LIMITS } from './hymnal-import.js';
import { userHymnals, userHymnal, hymnalEntries, cleared, songOpen } from './hymnals.js';
import { songLyrics } from './listener-routes.js';
import { songAttribution, COPYRIGHT_STATUSES, PENDING } from './attribution.js';
import { inAdminMode, assertAdminMode } from './admin.js';
import { rateLimit } from './auth.js';
import { audit } from './audit.js';

const notFound = (what) => new HttpError(404, `${what} not found`, 'not_found');

/** @param {object} ctx { r, store, auth, catalog, adminIds } (the shared route context) */
export function register({ r, store, auth, catalog, adminIds }) {
  const adminMode = (user) => inAdminMode(user, adminIds);

  // The hymnbooks this listener may open; an empty list hides the Hymnbook link.
  r.get('/api/hymnals', auth(async ({ res, user }) => {
    sendJson(res, 200, await userHymnals(store, await memberOrgIds(store, user), { admin: adminMode(user) }));
  }));

  // One hymnbook's index: every hymn's number and title, in number order.
  r.get('/api/hymnals/:id', auth(async ({ res, user, params }) => {
    const admin = adminMode(user);
    const hymnal = await userHymnal(store, await memberOrgIds(store, user), params.id, { admin });
    if (!hymnal) throw notFound('Hymnbook');
    sendJson(res, 200, { ...hymnal, entries: await hymnalEntries(store, hymnal.id, { admin }) });
  }));

  // One hymn: its words (global plus the listener's churches'), its sources
  // (the Listen button plays a YouTube one when the hymn has it), and the
  // numbers before and after it for paging through the book.
  r.get('/api/hymnals/:id/hymns/:number', auth(async ({ res, user, params }) => {
    const admin = adminMode(user);
    const orgIds = await memberOrgIds(store, user);
    const hymnal = await userHymnal(store, orgIds, params.id, { admin });
    if (!hymnal) throw notFound('Hymnbook');
    const number = int(params.number, { name: 'number', min: 1, max: 9999 });
    // A hymn held back (restricted, or awaiting permission) isn't in the book, and paging steps over it.
    const entry = await store.get(`SELECT s.id, s.title, s.artist, s.language, s.org_id, s.copyright_status FROM hymnal_entries e JOIN songs s ON s.id = e.song_id
      WHERE e.hymnal_id = ? AND e.number = ? AND ${cleared('s', { admin })}`, [hymnal.id, number]);
    if (!entry || (entry.org_id !== null && !orgIds.includes(entry.org_id))) throw notFound('Hymn');
    const page = (fn, op) => store.get(`SELECT ${fn}(e.number) AS n FROM hymnal_entries e JOIN songs s ON s.id = e.song_id
      WHERE e.hymnal_id = ? AND e.number ${op} ? AND ${cleared('s', { admin })}`, [hymnal.id, number]);
    const [prev, next, lyrics, attribution] = await Promise.all([
      page('max', '<'),
      page('min', '>'),
      songLyrics(store, catalog, entry.id, user),
      songAttribution(store, entry.id, orgIds, { prefer: hymnal.id, admin }),
    ]);
    // Words shown only to admins aren't played, presented or shared: no ways to listen.
    const held = admin && !(await isOpen(entry.id, orgIds));
    sendJson(res, 200, {
      hymnal, number,
      prev: prev?.n == null ? null : Number(prev.n),
      next: next?.n == null ? null : Number(next.n),
      song: { id: entry.id, title: entry.title, artist: entry.artist, language: entry.language },
      org_song: entry.org_id !== null, // a church's own hymn, not the catalog's
      attribution, // its book, number, writers and rights (server/attribution.js)
      ...lyrics,
      ...(held ? { sources: [], admin_only: true } : {}),
    });
  }));

  /** Whether listeners of these churches may see this song outside admin mode. */
  async function isOpen(songId, orgIds) {
    const open = songOpen('s', orgIds);
    return !!(await store.get(`SELECT 1 AS x FROM songs s WHERE s.id = ? AND ${open.sql}`, [songId, ...open.params]));
  }

  // A catalog hymn's rights status, set by an admin in admin mode: e.g. to
  // public_domain or licensed once its permission is given (it is then shown
  // wherever its hymnal is: one without a permission note stays hidden), or
  // back to pending_permission. Only songs of the global catalog that are in a
  // hymnal; a church's own songs aren't the catalog admins' to change.
  r.put('/api/admin/songs/:id/copyright-status', auth(async ({ req, res, user, params }) => {
    assertAdminMode(user, adminIds);
    await rateLimit(store, `user:${user.id}:copyright-status`, { limit: 300, windowSec: 3600, message: 'Too many changes, try again later' });
    const id = typeof params.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(params.id) ? params.id : null;
    const status = oneOf((await readJson(req)).status, COPYRIGHT_STATUSES, { name: 'status' });
    const song = id ? await store.get(`SELECT s.id, s.copyright_status FROM songs s
      WHERE s.id = ? AND s.org_id IS NULL AND EXISTS (SELECT 1 FROM hymnal_entries e JOIN hymnals h ON h.id = e.hymnal_id WHERE e.song_id = s.id AND h.org_id IS NULL)`, [id]) : null;
    if (!song) throw notFound('Song');
    const now = Date.now();
    const before = song.copyright_status || null;
    if (before !== status) {
      await store.tx(async (t) => {
        await t.run('UPDATE songs SET copyright_status = ?, updated_at = ? WHERE id = ? AND org_id IS NULL', [status, now, song.id]);
        await audit(t, { userId: user.id, action: 'song.copyright_status', targetType: 'song', targetId: song.id, details: { from: before, to: status }, now });
      });
    }
    sendJson(res, 200, { ok: true, id: song.id, copyright_status: status, pending: status === PENDING, public: await isOpen(song.id, []) });
  }));

  // Make a global hymnal public, once its permission is given: the admin
  // records the permission note (who, when, terms) and the credit line shown
  // with every hymn, and confirms; its hymns awaiting permission take the
  // chosen status. Admin mode only, like the status toggle above; a church's
  // own hymnal is 404 (not the catalog's).
  const hymnalId = (v) => (typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null);
  r.put('/api/admin/hymnals/:id/public', auth(async ({ req, res, user, params }) => {
    assertAdminMode(user, adminIds);
    await rateLimit(store, `user:${user.id}:hymnal-publish`, { limit: 30, windowSec: 3600, message: 'Too many changes, try again later' });
    const body = await readJson(req);
    const permission = str(body.permission, { name: 'permission', min: 10, max: PUBLISH_LIMITS.permission, multiline: true });
    const credit = str(body.credit, { name: 'credit', min: 1, max: PUBLISH_LIMITS.credit });
    const status = body.status == null ? PUBLISH_STATUSES[0] : oneOf(body.status, PUBLISH_STATUSES, { name: 'status' });
    if (body.confirm !== true) throw new HttpError(400, 'Confirm that you have permission to publish these words', 'invalid_input');
    const id = hymnalId(params.id);
    const out = id ? await publishHymnal(store, id, { permission, credit, status, userId: user.id }) : null;
    if (!out) throw notFound('Hymnbook');
    const shown = (await userHymnals(store, [])).find((x) => x.id === out.id);
    sendJson(res, 200, { ok: true, id: out.id, public: true, published: out.published, hymns: shown?.entries ?? 0 });
  }));

  // Take a global hymnal back out of sight (e.g. on a takedown request): its
  // permission note is cleared, which hides every hymn that came with it.
  r.delete('/api/admin/hymnals/:id/public', auth(async ({ res, user, params }) => {
    assertAdminMode(user, adminIds);
    await rateLimit(store, `user:${user.id}:hymnal-publish`, { limit: 30, windowSec: 3600, message: 'Too many changes, try again later' });
    const id = hymnalId(params.id);
    const out = id ? await unpublishHymnal(store, id, { userId: user.id }) : null;
    if (!out) throw notFound('Hymnbook');
    sendJson(res, 200, { ok: true, id: out.id, public: false });
  }));
}
