// What the church routes (church-routes.js) and the church song routes
// (church-songs.js) share: limits, id checks and reading pasted lyrics.
import { HttpError } from './http.js';
import { str } from './validate.js';
import { SECTION_LABEL } from './songs.js';
import { parseLyrics } from '../public/js/lyrics-parse.js';

export const LIMITS = Object.freeze({
  setlistsPerOrg: 500, itemsPerSetlist: 40, openInvitesPerOrg: 50, textChars: 500, songsPerOrg: 2000,
  sectionsPerSong: 30, linesPerSection: 12, charsPerLine: 120, arrangementLength: 100, arrangementsPerSong: 20, pasteChars: 20_000, orgsPerUser: 20,
});

export const bad = (message) => new HttpError(400, message, 'invalid_input');
export const notFound = (what = 'Not found') => new HttpError(404, what, 'not_found');

const ID = /^[A-Za-z0-9_-]{1,64}$/;
/** An id from the URL: 404 for anything that can't be one of ours. */
export const idParam = (v, what) => {
  if (typeof v !== 'string' || !ID.test(v)) throw notFound(what);
  return v;
};
export const optionalId = (v, name) => {
  if (v == null || v === '') return null;
  if (typeof v !== 'string' || !ID.test(v)) throw bad(`${name} is not valid`);
  return v;
};

export const splitLines = (s) => String(s ?? '').split('\n');
export const firstLine = (s) => splitLines(s)[0].slice(0, 80);
export const parseJson = (s, fallback) => { try { return JSON.parse(s); } catch { return fallback; } };

/** Pasted lyrics, parsed here and never trusted from the client (spec 4.2), within the limits: { sections, arrangement }. */
export function checkedLyrics(value) {
  const text = str(value, { name: 'text', min: 1, max: LIMITS.pasteChars, multiline: true });
  const { sections, arrangement } = parseLyrics(text);
  if (!sections.length) throw bad('No lyrics found in text');
  if (sections.length > LIMITS.sectionsPerSong) throw bad(`A song can have at most ${LIMITS.sectionsPerSong} sections`);
  for (const s of sections) {
    if (!SECTION_LABEL.test(s.label)) throw bad(`Section ${s.label}: at most 9 verses, and labels like V1, C, B`);
    if (s.lines.length > LIMITS.linesPerSection) throw bad(`Section ${s.label} has more than ${LIMITS.linesPerSection} lines: split it with a blank line`);
    const long = s.lines.find((l) => [...l].length > LIMITS.charsPerLine);
    if (long) throw bad(`Section ${s.label}: lines can be at most ${LIMITS.charsPerLine} characters`);
  }
  if (arrangement.length > LIMITS.arrangementLength) throw bad('The song repeats too many sections');
  return { sections, arrangement };
}
