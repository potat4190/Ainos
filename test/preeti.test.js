// The Nepali Christiya Bhajan converter (scripts/preeti.js, scripts/hymnal-from-text.js):
// Preeti-font text to Unicode Devanagari, and the book's text to hymnal files.
// Only made-up lines here: common words, not the book's.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { preetiToUnicode, preetiNumber } from '../scripts/preeti.js';
import { isEnglishLine, songLyrics, readBook, hymnalFiles, PARTS } from '../scripts/hymnal-from-text.js';
import { checkHymnal } from '../server/hymnal-import.js';
import { parseLyrics } from '../public/js/lyrics-parse.js';

test('Preeti to Unicode: letters, vowel signs before their consonant, reph after it, hooks and digits', () => {
  const cases = {
    'g]kfn': 'नेपाल',
    'k/d]Zj/': 'परमेश्वर',
    'o]z"': 'येशू',
    'v|Li6': 'ख्रीष्ट',
    'wd{': 'धर्म', // reph typed after its syllable
    'lbg': 'दिन', // ि typed before its consonant
    'ldq': 'मित्र',
    'zflGt': 'शान्ति', // ...and before a whole cluster
    'k|]d': 'प्रेम',
    'km': 'फ', // a hook glyph joined to its stem
    'em': 'झ',
    'cf': 'आ', 'cf]': 'ओ', 'cf}': 'औ', 'O{Zj/': 'ईश्वर', 'P]': 'ऐ',
    'xNn]n"ofx': 'हल्लेलूयाह',
    'ef]hg': 'भोजन',
    ';Gb]z': 'सन्देश',
    'cfTdf': 'आत्मा',
    '!@#': '१२३',
    '#M!^': '३:१६', // ः between digits is a colon
  };
  for (const [preeti, unicode] of Object.entries(cases)) assert.equal(preetiToUnicode(preeti), unicode, preeti);
  assert.equal(preetiToUnicode('lbg').normalize('NFC'), preetiToUnicode('lbg'), 'NFC');
  assert.equal(preetiNumber('!@#'), 123);
  assert.equal(preetiNumber('&%@'), 752);
});

test('English lines inside a song are kept as they are', () => {
  assert.equal(isEnglishLine('Praise the Lord, O my soul'), true);
  assert.equal(isEnglishLine('k|e o]z" ldq'), false);
  assert.equal(isEnglishLine('wd{ lbg'), false);
  assert.equal(isEnglishLine('Hallelujah Amen'), false);
  assert.equal(isEnglishLine('Hallelujah Amen', { afterEnglish: true }), true);
});

test('a song\'s lines become paste-format lyrics, the chorus sung once after each verse', () => {
  // The chorus printed first: once at the top, then after every verse.
  const first = songLyrics(['sf]M k|e o]z"', '!= lbg', '@= ldq']);
  assert.equal(first.lyrics, 'कोरस\nप्रभ येशू\n\nपद १\nदिन\n\nकोरस\n\nपद २\nमित्र\n\nकोरस');
  // The chorus printed after verse 1 (as the book often does): not sung twice there.
  const after = songLyrics(['!= lbg', 'sf]M k|e o]z"', '@= ldq']);
  assert.equal(after.lyrics, 'पद १\nदिन\n\nकोरस\nप्रभ येशू\n\nपद २\nमित्र\n\nकोरस');
  assert.deepEqual(parseLyrics(after.lyrics).arrangement, ['V1', 'C', 'V2', 'C']);
  assert.deepEqual(parseLyrics(first.lyrics).arrangement, ['C', 'V1', 'C', 'V2', 'C']);
  // No chorus or verses: one block. A loose verse number counts only in sequence.
  assert.equal(songLyrics(['g]kfn', 'ldq']).lyrics, 'नेपाल\nमित्र');
  assert.equal(songLyrics(['!= lbg', '@ ldq', '$ g]kfn']).lyrics, 'पद १\nदिन\n\nपद २\nमित्र\n४ नेपाल');
  // More than nine verses: the rest join the ninth.
  const ten = songLyrics(['!', '@', '#', '$', '%', '^', '&', '*', '(', '!)'].map((n, i) => `${n}= ${['lbg', 'ldq'][i % 2]}`));
  assert.equal(ten.verses, 10);
  assert.match(ten.lyrics, /पद ९\nदिन\nमित्र$/);
});

test('the book\'s text: headings, parts, the front page\'s Scripture, and files that are all pending', () => {
  const front = ['k|e o]z" ldq', 'lbg g]kfn', '–dQL ^M(–!#'].join('\n');
  const songs = [
    '! (Praise Him) :s]n C, tfn 3/',
    '4',
    '!= k|e o]z"',
    'sf]M lbg ldq',
    '@= g]kfn',
    '@ :s]n D, tfn c',
    'Praise the Lord, O my soul',
    'wd{ lbg',
  ].join('\n');
  const book = readBook([front, ...Array(17).fill(''), songs].join('\f'));
  const [bhajan] = book.parts;
  assert.equal(bhajan.id, 'ncb-bhajan');
  assert.deepEqual(bhajan.hymns.map((h) => [h.number, h.title, h.original_title, h.key, h.time]), [
    [1, 'प्रभ येशू', 'Praise Him', 'C', '3/4'],
    [2, 'Praise the Lord, O my soul', undefined, 'D', '4/4'],
  ]);
  assert.equal(bhajan.hymns[0].lyrics, 'पद १\nप्रभ येशू\n\nकोरस\nदिन मित्र\n\nपद २\nनेपाल\n\nकोरस');
  assert.ok(book.problems.some((p) => p.includes(`2 songs, expected ${PARTS[0].expected}`)), 'a short book is reported');
  assert.deepEqual([book.scripture.title, book.scripture.lyrics, book.scripture.scripture_reference], ['प्रभ येशू मित्र', 'दिन नेपाल', 'मत्ती ६:९–१३']);

  const files = hymnalFiles(book);
  assert.deepEqual(Object.keys(files), ['ncb-bhajan', 'ncb-korus', 'ncb-bal-korus', 'ncb-scripture']);
  for (const file of Object.values(files)) {
    assert.equal(file.copyright_status, 'pending_permission');
    assert.equal(file.permission, undefined, 'no permission note: the hymnal stays hidden');
    assert.ok(file.hymns.every((h) => h.copyright_status === 'pending_permission'));
  }
  // What the importer reads: no problems, every hymn pending, credits mapped.
  const checked = checkHymnal(files['ncb-bhajan']);
  assert.deepEqual(checked.problems, []);
  assert.deepEqual(checked.hymns.map((h) => [h.credits.hymnal_source, h.credits.category, h.credits.copyright_status]), [
    ['Nepali Christiya Bhajan', 'bhajan', 'pending_permission'],
    ['Nepali Christiya Bhajan', 'bhajan', 'pending_permission'],
  ]);
  const scripture = checkHymnal(files['ncb-scripture']);
  assert.deepEqual(scripture.problems, []);
  assert.deepEqual([scripture.hymns[0].credits.category, scripture.hymns[0].credits.scripture_reference], ['scripture', 'मत्ती ६:९–१३']);
});
