// Hymnbook routes: the numbered hymnals a listener may open (spec 5.8), and one
// hymn by its number with its words and any way to listen to it. A hymnal is
// shown only once its permission is recorded (server/hymnals.js); a church's
// own hymnal only to its members. Registered by createApp (server/app.js).
import { HttpError, sendJson } from './http.js';
import { memberOrgIds } from './orgs.js';
import { int } from './validate.js';
import { userHymnals, userHymnal, hymnalEntries, cleared } from './hymnals.js';
import { songLyrics } from './listener-routes.js';
import { songAttribution } from './attribution.js';

const notFound = (what) => new HttpError(404, `${what} not found`, 'not_found');

/** @param {object} ctx { r, store, auth, catalog } (the shared route context) */
export function register({ r, store, auth, catalog }) {
  // The hymnbooks this listener may open; an empty list hides the Hymnbook link.
  r.get('/api/hymnals', auth(async ({ res, user }) => {
    sendJson(res, 200, await userHymnals(store, await memberOrgIds(store, user)));
  }));

  // One hymnbook's index: every hymn's number and title, in number order.
  r.get('/api/hymnals/:id', auth(async ({ res, user, params }) => {
    const hymnal = await userHymnal(store, await memberOrgIds(store, user), params.id);
    if (!hymnal) throw notFound('Hymnbook');
    sendJson(res, 200, { ...hymnal, entries: await hymnalEntries(store, hymnal.id) });
  }));

  // One hymn: its words (global plus the listener's churches'), its sources
  // (the Listen button plays a YouTube one when the hymn has it), and the
  // numbers before and after it for paging through the book.
  r.get('/api/hymnals/:id/hymns/:number', auth(async ({ res, user, params }) => {
    const orgIds = await memberOrgIds(store, user);
    const hymnal = await userHymnal(store, orgIds, params.id);
    if (!hymnal) throw notFound('Hymnbook');
    const number = int(params.number, { name: 'number', min: 1, max: 9999 });
    // A hymn held back as restricted isn't in the book, and paging steps over it.
    const entry = await store.get(`SELECT s.id, s.title, s.artist, s.language, s.org_id FROM hymnal_entries e JOIN songs s ON s.id = e.song_id
      WHERE e.hymnal_id = ? AND e.number = ? AND ${cleared('s')}`, [hymnal.id, number]);
    if (!entry || (entry.org_id !== null && !orgIds.includes(entry.org_id))) throw notFound('Hymn');
    const page = (fn, op) => store.get(`SELECT ${fn}(e.number) AS n FROM hymnal_entries e JOIN songs s ON s.id = e.song_id
      WHERE e.hymnal_id = ? AND e.number ${op} ? AND ${cleared('s')}`, [hymnal.id, number]);
    const [prev, next, lyrics, attribution] = await Promise.all([
      page('max', '<'),
      page('min', '>'),
      songLyrics(store, catalog, entry.id, user),
      songAttribution(store, entry.id, orgIds, { prefer: hymnal.id }),
    ]);
    sendJson(res, 200, {
      hymnal, number,
      prev: prev?.n == null ? null : Number(prev.n),
      next: next?.n == null ? null : Number(next.n),
      song: { id: entry.id, title: entry.title, artist: entry.artist, language: entry.language },
      org_song: entry.org_id !== null, // a church's own hymn, not the catalog's
      attribution, // its book, number, writers and rights (server/attribution.js)
      ...lyrics,
    });
  }));
}
