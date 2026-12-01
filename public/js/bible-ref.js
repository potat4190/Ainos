// Bible references as people write them ("Psalm 23", "1 cor 13:4-7", "Phil 4",
// "भजनसंग्रह २३:१") to the USFM form Ainos stores (PSA.23, 1CO.13.4-7), and
// back to an English name. Shared by the server (search, Scripture) and the
// browser (the setlist's Scripture picker). Pure; no verse counts: a chapter or
// verse that doesn't exist is simply not found where it is looked up.
import { westernDigits } from './hymn-number.js';

// [USFM code, English name, other names and abbreviations, Nepali name(s)].
// A name's first letters work too when only one book starts with them.
const BOOKS = [
  ['GEN', 'Genesis', 'gn', 'उत्पत्ति'], ['EXO', 'Exodus', 'ex', 'प्रस्थान'], ['LEV', 'Leviticus', 'lv', 'लेवी', 'लेवीहरू'],
  ['NUM', 'Numbers', 'nm nb', 'गन्ती'], ['DEU', 'Deuteronomy', 'dt', 'व्यवस्था'], ['JOS', 'Joshua', '', 'यहोशू'],
  ['JDG', 'Judges', 'judg', 'न्यायकर्ता', 'न्यायकर्ताहरू'], ['RUT', 'Ruth', 'ru', 'रूथ'],
  ['1SA', '1 Samuel', '1sm', '१ शमूएल'], ['2SA', '2 Samuel', '2sm', '२ शमूएल'], ['1KI', '1 Kings', '1kgs', '१ राजा', '१ राजाहरू'],
  ['2KI', '2 Kings', '2kgs', '२ राजा', '२ राजाहरू'], ['1CH', '1 Chronicles', '', '१ इतिहास'], ['2CH', '2 Chronicles', '', '२ इतिहास'],
  ['EZR', 'Ezra', '', 'एज्रा'], ['NEH', 'Nehemiah', '', 'नहेम्याह'], ['EST', 'Esther', '', 'एस्तर'], ['JOB', 'Job', 'jb', 'अय्यूब'],
  ['PSA', 'Psalm', 'psalms ps pss psm', 'भजनसंग्रह', 'भजनसङ्ग्रह'], ['PRO', 'Proverbs', 'prv', 'हितोपदेश'], ['ECC', 'Ecclesiastes', '', 'उपदेशक'],
  ['SNG', 'Song of Songs', 'songofsolomon sos', 'श्रेष्ठगीत'], ['ISA', 'Isaiah', 'is', 'यशैया'], ['JER', 'Jeremiah', 'jr', 'यर्मिया'],
  ['LAM', 'Lamentations', '', 'विलाप'], ['EZK', 'Ezekiel', '', 'इजकिएल'], ['DAN', 'Daniel', 'dn', 'दानिएल', 'दानियल'], ['HOS', 'Hosea', '', 'होशे'],
  ['JOL', 'Joel', 'jl', 'योएल'], ['AMO', 'Amos', '', 'आमोस'], ['OBA', 'Obadiah', '', 'ओबदिया'], ['JON', 'Jonah', 'jnh', 'योना'],
  ['MIC', 'Micah', '', 'मीका'], ['NAM', 'Nahum', '', 'नहूम'], ['HAB', 'Habakkuk', '', 'हबकूक'], ['ZEP', 'Zephaniah', '', 'सपन्याह'],
  ['HAG', 'Haggai', '', 'हाग्गै'], ['ZEC', 'Zechariah', '', 'जकरिया'], ['MAL', 'Malachi', '', 'मलाकी'],
  ['MAT', 'Matthew', 'mt', 'मत्ती'], ['MRK', 'Mark', 'mk', 'मर्कूस'], ['LUK', 'Luke', 'lk', 'लूका'], ['JHN', 'John', 'jn', 'यूहन्ना'],
  ['ACT', 'Acts', '', 'प्रेरित'], ['ROM', 'Romans', 'rm', 'रोमी'], ['1CO', '1 Corinthians', '', '१ कोरिन्थी'], ['2CO', '2 Corinthians', '', '२ कोरिन्थी'],
  ['GAL', 'Galatians', '', 'गलाती'], ['EPH', 'Ephesians', '', 'एफिसी'], ['PHP', 'Philippians', 'phil', 'फिलिप्पी'], ['COL', 'Colossians', '', 'कलस्सी'],
  ['1TH', '1 Thessalonians', '', '१ थिस्सलोनिकी'], ['2TH', '2 Thessalonians', '', '२ थिस्सलोनिकी'],
  ['1TI', '1 Timothy', '1tm', '१ तिमोथी'], ['2TI', '2 Timothy', '2tm', '२ तिमोथी'], ['TIT', 'Titus', '', 'तीतस'], ['PHM', 'Philemon', 'phlm', 'फिलेमोन'],
  ['HEB', 'Hebrews', '', 'हिब्रू'], ['JAS', 'James', 'jm', 'याकूब'], ['1PE', '1 Peter', '1pt', '१ पत्रुस'], ['2PE', '2 Peter', '2pt', '२ पत्रुस'],
  ['1JN', '1 John', '', '१ यूहन्ना'], ['2JN', '2 John', '', '२ यूहन्ना'], ['3JN', '3 John', '', '३ यूहन्ना'],
  ['JUD', 'Jude', '', 'यहूदा'], ['REV', 'Revelation', 'rv revelations', 'प्रकाश'],
];

/** English book names by USFM code. */
export const BOOK_NAMES = Object.fromEntries(BOOKS.map(([code, name]) => [code, name]));

// Letters, marks and digits only, in lower case: "1 Cor." → "1cor".
const squash = (s) => westernDigits(s).normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
const EXACT = new Map(BOOKS.flatMap(([code, name, short, ...nepali]) =>
  [code, name, ...short.split(' ').filter(Boolean), ...nepali].map((n) => [squash(n), code])));
const NAMES = BOOKS.map(([code, name]) => [squash(name), code]);
const ONE_CHAPTER = new Set(['OBA', 'PHM', '2JN', '3JN', 'JUD']);
const MIN_PREFIX = 3; // letters of a book name that may stand for it

/** The USFM code of a book as someone writes it ("1st Cor", "II Kings", "Psalms"), or null. */
export function bookCode(text) {
  const q = squash(String(text ?? '').trim()
    .replace(/^(?:1st|first|i)(?=[\s.])/i, '1').replace(/^(?:2nd|second|ii)(?=[\s.])/i, '2').replace(/^(?:3rd|third|iii)(?=[\s.])/i, '3'));
  if (EXACT.has(q)) return EXACT.get(q);
  if (q.replace(/^\d/, '').length < MIN_PREFIX) return null;
  const found = NAMES.filter(([n]) => n.startsWith(q));
  return found.length === 1 ? found[0][1] : null;
}

const USFM = /^([1-3]?[A-Z]{2,3})\.(\d{1,3})(?:\.(\d{1,3})(?:-(\d{1,3}))?)?$/i;
// Book (with its number, as 1, 1st or a Roman numeral), chapter, verse, last verse.
const WRITTEN = /^((?:[1-3](?:st|nd|rd)?\s*)?[\p{L}\p{M}][\p{L}\p{M}.\s]*?)[.\s]*(\d{1,3})(?:\s*[:.\s]\s*(\d{1,3})(?:\s*[-‐-―]\s*(\d{1,3}))?)?$/iu;

// "Jude 3-5": verses of a book with one chapter.
const ONE_CHAPTER_VERSES = /^((?:[1-3](?:st|nd|rd)?\s*)?[\p{L}\p{M}][\p{L}\p{M}.\s]*?)[.\s]*(\d{1,3})\s*[-\u2010-\u2015]\s*(\d{1,3})$/iu;

/** A reference as written to USFM form ("Psalm 23:1-3" → "PSA.23.1-3"), or null when it isn't one. */
export function parseReference(text) {
  const q = westernDigits(text).trim().replace(/\s+/g, ' ');
  if (!q || q.length > 40) return null;
  const verses = ONE_CHAPTER_VERSES.exec(q);
  if (verses && ONE_CHAPTER.has(bookCode(verses[1]))) return parseReference(`${verses[1]} 1:${verses[2]}-${verses[3]}`);
  const m = USFM.exec(q) || WRITTEN.exec(q);
  const code = m && bookCode(m[1]);
  if (!code) return null;
  let [chapter, from, to] = [m[2], m[3], m[4]].map((x) => (x === undefined ? undefined : Number(x)));
  // "Jude 3" is verse 3 of its only chapter.
  if (ONE_CHAPTER.has(code) && from === undefined && chapter > 1) [chapter, from] = [1, chapter];
  if (chapter < 1 || (from !== undefined && from < 1) || (to !== undefined && to <= from)) return null;
  return `${code}.${chapter}${from !== undefined ? `.${from}` : ''}${to !== undefined ? `-${to}` : ''}`;
}

const SECTION_LINE = /^(V[1-9]|PC|C2?|B|T|I|E)\s*:\s*(.+)$/i;

/**
 * A song's Scripture as an admin writes it, one passage a line: "Psalm 23", or
 * "V2: Romans 12:1" for one section. → { references: [{ usfm, section_label }], bad: lines that can't be read }
 */
export function parseSongReferences(text) {
  const references = [];
  const bad = [];
  for (const line of String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const m = SECTION_LINE.exec(line);
    const usfm = parseReference(m ? m[2] : line);
    if (usfm) references.push({ usfm, section_label: m ? m[1].toUpperCase() : null });
    else bad.push(line);
  }
  return { references, bad };
}

/** "PHP.4.6-7" → "Philippians 4:6-7". */
export function referenceName(usfm) {
  const [book, chapter, verses] = usfm.split('.');
  return `${BOOK_NAMES[book]} ${chapter}${verses ? `:${verses}` : ''}`;
}

/** Do two references share a verse? Both in USFM form; a whole chapter holds each of its verses. */
export function overlaps(a, b) {
  const [[bookA, chapA, versesA], [bookB, chapB, versesB]] = [a.split('.'), b.split('.')];
  if (bookA !== bookB || chapA !== chapB) return false;
  if (!versesA || !versesB) return true;
  const range = (v) => { const [from, to = from] = v.split('-').map(Number); return [from, to]; };
  const [[fromA, toA], [fromB, toB]] = [range(versesA), range(versesB)];
  return fromA <= toB && fromB <= toA;
}
