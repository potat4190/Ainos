#!/usr/bin/env node
// Nepali Christiya Bhajan, as text from its PDF, → hymnal files for
// scripts/import-hymnal.js. The book is typed in a Preeti-layout font, so its
// text is ASCII that the font draws as Devanagari (scripts/preeti.js converts
// it). Every hymn is written as pending_permission: admin-only until its
// rights are cleared (server/hymnals.js), and the files carry no permission
// note, so no hymnal is public either.
//
//   pdftotext -raw -enc UTF-8 "Nepali Christiya Bhajan.pdf" book.txt
//   node scripts/hymnal-from-text.js book.txt private/
//
// Writes four files (numbers start again in each part of the book):
//   ncb-bhajan.json     the bhajans
//   ncb-korus.json      the choruses
//   ncb-bal-korus.json  the children's choruses
//   ncb-scripture.json  the Scripture printed at the front (the Lord's Prayer)
// The output is the book's words: keep it out of the repository (private/ is
// git-ignored). Imported as it is, admins alone can see it; it becomes public only once
// an admin records its permission (admin mode: Make public; or import-hymnal.js --publish).
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { preetiToUnicode, preetiNumber } from './preeti.js';

const SOURCE = 'Nepali Christiya Bhajan';
// Shown with every hymn. While the hymns are pending, only admins see them; making the
// hymnal public (admin mode, or import-hymnal.js --publish) can give the rights holders' own line.
const CREDIT = 'Nepali Christiya Bhajan. Copyright in the words remains with their writers, translators and publishers.';
const STATUS = 'pending_permission';

// The parts of the book, in order: each numbers its songs from 1.
export const PARTS = [
  { id: 'ncb-bhajan', name: 'Nepali Christiya Bhajan', category: 'bhajan', source: SOURCE, expected: 752 },
  { id: 'ncb-korus', name: 'Nepali Christiya Bhajan: Choruses', category: 'korus', source: SOURCE, expected: 329 },
  { id: 'ncb-bal-korus', name: "Nepali Christiya Bhajan: Children's choruses", category: 'korus', source: `${SOURCE} (बाल कोरस)`, expected: 70 },
];
const FIRST_SONG_PAGE = 19; // pages 2-18 are the topic index

const DIGITS = '[!@#$%^&*()]';
// A song's heading: its number, then any of an English title in brackets, a
// note in Nepali ("-…_" is "(…)" in the font), the key (":s]n" = स्केल) and
// the time (tfn = ताल).
const HEADING = new RegExp(`^(${DIGITS}{1,3})(?:\\s+|$)(?:\\(((?:[^()]|\\([^()]*\\))*)\\))?\\s*(?:-([^_]*)_)?\\s*(.*)$`);
const KEY_TIME = /^:s\]n\s*(.*?)(?:\s*,?\s*tfn\s*(.*))?$/;
const VERSE = new RegExp(`^(${DIGITS}{1,2})=\\s*`);
// Some verses are numbered without the full stop ("! …"): taken as a verse only when it is the next number.
const VERSE_LOOSE = new RegExp(`^(${DIGITS}{1,2})\\s+(?=\\S)`);
// A stray "*" (८ in the font) typed before स्वर्ग in a few songs.
const STRAY = /\*\s+(?=:ju)/g;
const CHORUS = /^sf\]M\s*/; // कोः
const TIME_REST = /^\/?\d{1,2}$/; // a time signature's other half, on a line of its own ("3/" then "4")

/** A line printed in the Latin font (English words inside a song), kept as it is. */
const ENGLISH = new Set('a an and are as be but by come for from god he his holy i in is it jesus king lord love me my name o of oh on our praise savior saviour so that the thee their them there they this thou thy to us was we who will with yes you your'.split(' '));
// afterEnglish: the line before was English, so this one need only look like words (each with a vowel).
export function isEnglishLine(line, { afterEnglish = false } = {}) {
  if (/[[\]{}\\|;"'/+=<>]/.test(line)) return false;
  const words = line.toLowerCase().match(/[a-z]+/g) || [];
  if (words.length < 2) return false;
  if (afterEnglish && words.every((w) => /[aeiouy]/.test(w))) return true;
  return words.filter((w) => ENGLISH.has(w)).length / words.length >= 0.3;
}

/** A line of a song → Unicode. */
const text = (line, opts) => (isEnglishLine(line, opts) ? line.trim() : preetiToUnicode(line).replace(/\s+/g, ' ').trim());

/** A song's first line, for its title: no repeat marks "(२)" or closing punctuation. */
function titleOf(line) {
  return line.replace(/\s*\([०-९\d]+\)\s*/g, ' ').replace(/[\s,.;:।!?–-]+$/u, '').replace(/\s+/g, ' ').trim();
}

/** The time signature as printed: c = common time, ¢ = cut time. */
const timeOf = (s) => (s === 'c' ? '4/4' : s === '¢' ? '2/2' : s.replace(/\s+/g, ''));

/**
 * A song's printed lines → paste-format lyrics (public/js/lyrics-parse.js):
 * the chorus (कोः) once with its label and again after each verse, verses as
 * पद N. A song with neither is one block.
 */
export function songLyrics(lines) {
  const blocks = []; // { kind: 'C' | 'V' | null, n, lines }
  let current = null;
  let afterEnglish = false;
  let lastVerse = 0;
  for (const raw of lines) {
    let line = raw.replace(STRAY, '');
    let start = null;
    if (CHORUS.test(line)) { start = { kind: 'C' }; line = line.replace(CHORUS, ''); } else {
      const v = VERSE.exec(line);
      const loose = !v && VERSE_LOOSE.exec(line);
      const m = v || (loose && preetiNumber(loose[1]) === lastVerse + 1 ? loose : null);
      if (m) { start = { kind: 'V', n: preetiNumber(m[1]) }; line = line.slice(m[0].length); lastVerse = start.n; }
    }
    if (start || !current) { current = { ...(start || { kind: null }), lines: [] }; blocks.push(current); }
    afterEnglish = isEnglishLine(line, { afterEnglish });
    const out = text(line, { afterEnglish });
    if (out) current.lines.push(out);
  }
  let kept = blocks.filter((b) => b.lines.length);
  const chorus = kept.find((b) => b.kind === 'C');
  const verses = kept.filter((b) => b.kind === 'V');
  // The app numbers verses 1-9 (server/songs.js): a song with more shows the rest with the ninth.
  if (verses.length > 9) {
    const ninth = verses[8];
    for (const v of verses.slice(9)) ninth.lines.push(...v.lines);
    kept = kept.filter((b) => !verses.slice(9).includes(b));
  }
  const parts = [];
  const nepaliNumber = (n) => String(n).replace(/\d/g, (d) => '०१२३४५६७८९'[d]);
  for (const [i, b] of kept.entries()) {
    if (b.kind === 'C') parts.push(['कोरस', ...b.lines].join('\n'));
    else if (b.kind === 'V') {
      parts.push([`पद ${nepaliNumber(b.n)}`, ...b.lines].join('\n'));
      // Sung after every verse; where the book prints it right after this one, that is the time.
      if (chorus && kept[i + 1] !== chorus) parts.push('कोरस');
    } else parts.push(b.lines.join('\n'));
  }
  // A chorus printed after the verses (rare) is not sung again after itself.
  if (chorus && !verses.length && parts.at(-1) === 'कोरस') parts.pop();
  return { lyrics: parts.join('\n\n'), firstLine: kept[0]?.lines[0] ?? '', verses: verses.length, chorus: !!chorus };
}

/** The book's text (pdftotext -raw) → { parts: [{ ...PARTS[i], hymns }], scripture, problems, notes }. */
export function readBook(bookText) {
  const pages = bookText.replace(/\r\n?/g, '\n').split('\f');
  const problems = [];
  const notes = []; // worth knowing, not wrong

  // Page 1: the Lord's Prayer in Nepali, then the same in English (not taken), then the references.
  const front = pages[0].split('\n').map((l) => l.trim()).filter(Boolean);
  const refAt = front.findIndex((l) => /^[–-]dQL\s/.test(l));
  const prayer = refAt > 0 ? front.slice(0, refAt) : [];
  const scripture = prayer.length ? {
    number: 1,
    title: text(prayer[0]),
    lyrics: prayer.slice(1).map(text).join('\n'),
    scripture_reference: text(front[refAt]).replace(/^[–-]\s*/, ''),
  } : null;
  if (!scripture) problems.push("page 1: the Lord's Prayer and its reference were not found");

  const lines = pages.slice(FIRST_SONG_PAGE - 1).join('\n').split('\n').map((l) => l.replace(/\s+$/, '')).filter((l) => l.trim());
  const out = PARTS.map((p) => ({ ...p, hymns: [] }));
  let part = 0;
  let song = null;
  const finish = () => {
    if (!song) return;
    const { lyrics, firstLine, verses } = songLyrics(song.lines);
    const where = `${out[part].id} ${song.number}`;
    if (!lyrics) problems.push(`${where}: no words`);
    if (verses > 9) notes.push(`${where}: ${verses} verses; verses 9-${verses} are shown together as verse 9`);
    out[part].hymns.push({
      number: song.number,
      title: titleOf(firstLine) || `${song.number}`,
      ...(song.englishTitle ? { original_title: song.englishTitle } : {}),
      ...(song.key ? { key: song.key } : {}),
      ...(song.time ? { time: song.time } : {}),
      ...(song.note ? { note: song.note } : {}),
      copyright_status: STATUS,
      lyrics,
    });
    song = null;
  };
  const heading = (line, number) => {
    const m = HEADING.exec(line);
    if (!m || preetiNumber(m[1]) !== number) return null;
    const rest = m[4].trim();
    if (rest && !KEY_TIME.test(rest) && !/^tfn\s/.test(rest)) return null;
    const kt = KEY_TIME.exec(rest);
    // A chorus printed on the heading's line (one song does): the words go to the song.
    const spill = kt?.[2] ? /^(\S*)\s+(sf\]M.*)$/.exec(kt[2]) : null;
    if (spill) kt[2] = spill[1];
    return { spill: spill?.[2] ?? null, englishTitle: m[2]?.trim() || null, note: m[3] ? preetiToUnicode(m[3]).trim() : null, key: kt?.[1]?.trim() || null, time: kt ? kt[2]?.trim() || null : (/^tfn\s+(.*)$/.exec(rest)?.[1] ?? null) };
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const next = (song?.number ?? 0) + 1;
    let h = heading(line, next);
    if (!h && part + 1 < out.length && out[part].hymns.length + (song ? 1 : 0) >= out[part].expected) {
      // The next part of the book starts again at 1 (it has no heading line of its own).
      const first = heading(line, 1);
      if (first) { finish(); part++; h = first; }
    }
    if (h) {
      finish();
      const { spill, ...about } = h;
      song = { number: song ? next : out[part].hymns.length + 1, lines: spill ? [spill] : [], ...about };
      if (h.time && /\d\/?$/.test(h.time) && TIME_REST.test(lines[i + 1]?.trim() ?? '')) {
        const restOf = lines[++i].trim();
        song.time = `${h.time}${h.time.endsWith('/') || restOf.startsWith('/') ? '' : '/'}${restOf}`;
      }
      if (song.time) song.time = timeOf(song.time);
      continue;
    }
    if (!song) { problems.push(`line ${i + 1}: words before the first song`); continue; }
    song.lines.push(line);
  }
  finish();

  for (const p of out) {
    const numbers = p.hymns.map((h) => h.number);
    if (numbers.length !== p.expected) problems.push(`${p.id}: ${numbers.length} songs, expected ${p.expected}`);
    numbers.forEach((n, i) => { if (n !== i + 1) problems.push(`${p.id}: song ${i + 1} is numbered ${n}`); });
  }
  return { parts: out, scripture, problems, notes };
}

/** The import files' contents: { [id]: hymnal file object }. */
export function hymnalFiles({ parts, scripture }) {
  const files = {};
  for (const p of parts) {
    files[p.id] = { id: p.id, name: p.name, language: 'ne', hymnal_source: p.source, category: p.category, credit: CREDIT, copyright_status: STATUS, hymns: p.hymns };
  }
  if (scripture) {
    files['ncb-scripture'] = {
      id: 'ncb-scripture', name: 'Nepali Christiya Bhajan: Scripture', language: 'ne', hymnal_source: SOURCE, category: 'scripture', credit: CREDIT, copyright_status: STATUS,
      hymns: [{ ...scripture, copyright_status: STATUS }],
    };
  }
  return files;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const [input, outDir] = process.argv.slice(2);
  if (!input || !outDir) {
    console.error('Usage: node scripts/hymnal-from-text.js <book.txt from pdftotext -raw -enc UTF-8> <output folder>');
    process.exit(2);
  }
  const book = readBook(readFileSync(input, 'utf8'));
  mkdirSync(outDir, { recursive: true });
  for (const [id, file] of Object.entries(hymnalFiles(book))) {
    writeFileSync(join(outDir, `${id}.json`), `${JSON.stringify(file, null, 2)}\n`);
    console.log(`${id}.json: ${file.hymns.length} ${file.hymns.length === 1 ? 'entry' : 'entries'}`);
  }
  for (const n of book.notes) console.log(`note: ${n}`);
  if (book.problems.length) {
    console.log(`\n${book.problems.length} problem(s) to look at:`);
    for (const p of book.problems.slice(0, 100)) console.log(`- ${p}`);
    process.exitCode = 1;
  }
}
