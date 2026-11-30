// "Hymn number → YouTube link" lists (spec 5.8, owner Q34): give a hymnal's
// hymns their Listen button in one go. Used by scripts/link-hymns.js.
//
// A list is plain text, one hymn a line: the number, then the link (or the
// 11-character video id), with a comma, tab, semicolon or spaces between. A
// title may stand between them, and "12." or "12)" is a number too:
//
//   12, https://youtu.be/abcdefghijk
//   १३	https://www.youtube.com/watch?v=lmnopqrstuv
//   # a line starting with # and a space is a note; a header above the first hymn is skipped
//
// Only the video id is read from a link, never the page. YouTube's own data
// says whether a video may be played here (public and embeddable); one that
// may not is reported and left out.
import { parseVideoUrl, importVideo, isImportable } from './youtube-import.js';
import { westernDigits } from '../public/js/hymn-number.js';
import { inList } from './store.js';

const MAX_LINES = 5000;

/**
 * Read a list. → { links: [{ line, number, videoId }], problems: [string] }
 * A video may stand for one hymn only; a hymn may have several videos.
 */
export function parseHymnLinks(text) {
  const links = [];
  const problems = [];
  const hymnOf = new Map(); // video id → number
  const lines = String(text ?? '').replace(/^\uFEFF/, '').split(/\r\n?|\n/);
  if (lines.length > MAX_LINES) return { links, problems: [`The list has ${lines.length} lines; at most ${MAX_LINES} are read`] };
  lines.forEach((raw, i) => {
    const line = i + 1;
    const s = raw.trim();
    if (!s || /^#(?!\d)/.test(s)) return; // a note; #12 is hymn 12
    const m = /^"?#?(\d{1,4})"?(?:[.):]\s*|\s*[,;\t]\s*|\s+(?:[-\u2013]\s+)?)(.*)$/.exec(westernDigits(s));
    if (!m) {
      // A header ("Number, Link", "Hymnal 2024") doesn't start with a number and has no link.
      if (!links.length && !problems.length && !/^"?#?\d/.test(westernDigits(s)) && !/https?:|youtu/i.test(s)) return;
      problems.push(`Line ${line}: needs a hymn number, then a YouTube link`);
      return;
    }
    const number = Number(m[1]);
    // The rest as it was typed: a link must not have its own digits changed.
    const rest = s.slice(s.length - m[2].length).trim();
    const words = rest.split(/[,;\t ]+/).map((w) => w.replace(/^["(<]+|[">)]+$/g, '')).filter(Boolean);
    // A link if there is one; else the last word that is a video id (a title before it may hold an 11-letter word).
    const isLink = (w) => /^https?:|youtu|\//i.test(w);
    const word = words.some(isLink) ? words.find((w) => isLink(w) && parseVideoUrl(w)) : words.findLast((w) => parseVideoUrl(w));
    const videoId = word ? parseVideoUrl(word) : null;
    if (number < 1) problems.push(`Line ${line}: ${m[1]} is not a hymn number`);
    else if (!videoId) problems.push(`Line ${line}: hymn ${number} has no YouTube link this can read`);
    else if (hymnOf.has(videoId) && hymnOf.get(videoId) !== number) problems.push(`Line ${line}: this video is already hymn ${hymnOf.get(videoId)}’s`);
    else if (!hymnOf.has(videoId)) {
      hymnOf.set(videoId, number);
      links.push({ line, number, videoId });
    }
  });
  return { links, problems };
}

/** Why a video can't be used, in words; null when it can. */
function refusal(v) {
  if (!v) return 'not on YouTube (deleted, private, or a wrong link)';
  if (!v.public) return 'not public';
  if (!v.embeddable) return 'its owner doesn’t allow playing it outside YouTube';
  if (v.live) return 'a live stream';
  return isImportable(v) ? null : 'can’t be used';
}

/**
 * Link videos to a hymnal's hymns.
 *
 * @param {object} deps { store, youtube (server/youtube.js client), userId?, now? }
 * @param {string} hymnalId  a hymnal every church may use (a church's own
 *   songs can't have global sources)
 * @param {Array} links      from parseHymnLinks
 * @param {object} options   check: look everything up, write nothing;
 *   move: take over a video another song has
 * @returns {{ hymnal, results: [{ line, number, videoId, status, title?, note? }] }}
 *   status: added | exists | moved | restored | skipped (see note); with check, 'ok' for what would be written
 */
export async function linkHymns({ store, youtube, userId = null, now = Date.now() }, hymnalId, links, { check = false, move = false } = {}) {
  const hymnal = await store.get('SELECT id, name, org_id FROM hymnals WHERE id = ?', [String(hymnalId)]);
  if (!hymnal) throw new Error(`No hymnal with the id ${hymnalId}`);
  if (hymnal.org_id !== null) throw new Error('This hymnal is one church’s own; only a hymnal every church may use can have YouTube links');
  const entries = await store.all('SELECT number, song_id FROM hymnal_entries WHERE hymnal_id = ?', [hymnal.id]);
  const songOf = new Map(entries.map((e) => [Number(e.number), e.song_id]));

  const details = links.length ? await youtube.videoDetails(links.map((l) => l.videoId)) : { ok: true, videos: [] };
  if (!details.ok) throw new Error(details.reason === 'no_key' ? 'YOUTUBE_API_KEY is not set: YouTube can’t be asked about the videos' : `YouTube could not be asked about the videos (${details.reason})`);
  const videoOf = new Map(details.videos.map((v) => [v.videoId, v]));
  const ids = links.map((l) => l.videoId);
  const taken = new Map();
  for (let i = 0; i < ids.length; i += 500) {
    const some = ids.slice(i, i + 500);
    for (const r of await store.all(`SELECT youtube_video_id, song_id FROM song_sources WHERE youtube_video_id IN (${inList(some)})`, some)) taken.set(r.youtube_video_id, r.song_id);
  }

  const results = [];
  for (const l of links) {
    const songId = songOf.get(l.number);
    const video = videoOf.get(l.videoId);
    const skip = (note) => results.push({ ...l, status: 'skipped', title: video?.title, note });
    if (!songId) { skip(`the hymnal has no hymn ${l.number}`); continue; }
    const no = refusal(video);
    if (no) { skip(no); continue; }
    const other = taken.has(l.videoId) && taken.get(l.videoId) !== songId;
    if (other && !move) { skip('this video already belongs to another song (--move takes it over)'); continue; }
    if (check) { results.push({ ...l, status: 'ok', title: video.title }); continue; }
    const { status } = await importVideo(store, video, { via: 'admin', songId, userId, now });
    if (status === 'private') skip('this video belongs to a church’s own song');
    else results.push({ ...l, status, title: video.title });
  }
  return { hymnal: { id: hymnal.id, name: hymnal.name }, results };
}
