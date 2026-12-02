// A hymn's credits (server/attribution.js): read from a hymnal file with their
// defaults, stored on the song, filled in for older rows, sent with the song,
// and shown as the attribution footer's lines (public/js/attribution.js).
// Songs whose rights aren't cleared stay hidden while EXCLUDE_RESTRICTED_LYRICS is on.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer, signup } from './helpers.js';
import { checkHymnal, importHymnal, removeHymnal, hymnSongId } from '../server/hymnal-import.js';
import { attribution, ATTRIBUTION_FIELDS, DEFAULT_HYMNAL_SOURCE } from '../server/attribution.js';
import { attributionLines, partText, isNivExcerpt } from '../public/js/attribution.js';
import { STRINGS } from '../public/js/i18n.js';

const SAMPLE = JSON.parse(fs.readFileSync(new URL('./fixtures/hymnal-sample.json', import.meta.url), 'utf8'));
const WORDS = 'पहिलो हरफ\nदोस्रो हरफ';
const PLACEHOLDER = 'Placeholder words written for Ainos (not a real hymnal).';

// Placeholder titles and words written for these tests; the names are made up.
const creditsBook = () => ({
  id: 'credits-book',
  name: 'Credits test book',
  language: 'ne',
  permission: 'Placeholder text written for Ainos tests. Not a real hymnal.',
  credit: PLACEHOLDER,
  hymns: [
    // Everything given.
    { number: 1, title: 'पूरा विवरण', lyrics: WORDS, hymn_number: '१', lyricist: 'नमुना लेखक', translator: 'Sample Translator', copyright_status: 'licensed', copyright_holder: 'Sample Publisher' },
    // Nothing but the number: every credit takes its default.
    { number: 2, title: 'आधा विवरण', lyrics: WORDS },
    // An older file: its "author" is the lyricist.
    { number: 3, title: 'पुरानो फाइल', author: 'पुरानो लेखक', lyrics: WORDS },
    // A Scripture reading from the NIV.
    { number: 4, title: 'प्रभुको प्रार्थना', lyrics: WORDS, category: 'scripture', scripture_reference: 'मत्ती ६:९-१३', copyright_status: 'licensed', copyright_holder: 'Biblica, Inc.' },
    // Rights not cleared yet.
    { number: 5, title: 'रोकिएको कोरस', lyrics: WORDS, category: 'korus', copyright_status: 'restricted' },
  ],
});

const NULLS = Object.fromEntries(ATTRIBUTION_FIELDS.map((f) => [f, null]));
const FULL = { ...NULLS, hymnal_source: DEFAULT_HYMNAL_SOURCE, hymn_number: '१', category: 'bhajan', lyricist: 'नमुना लेखक', translator: 'Sample Translator', copyright_status: 'licensed', copyright_holder: 'Sample Publisher' };
const PARTIAL = { ...NULLS, hymnal_source: DEFAULT_HYMNAL_SOURCE, hymn_number: '2', category: 'bhajan', copyright_status: 'committee_attributed' };
const SCRIPTURE = { ...NULLS, hymnal_source: DEFAULT_HYMNAL_SOURCE, hymn_number: '4', category: 'scripture', copyright_status: 'licensed', copyright_holder: 'Biblica, Inc.', scripture_reference: 'मत्ती ६:९-१३' };

test('checkHymnal reads each hymn\'s credits, with their defaults', () => {
  const read = checkHymnal(creditsBook());
  assert.deepEqual(read.problems, []);
  const credits = Object.fromEntries(read.hymns.map((h) => [h.number, h.credits]));
  assert.deepEqual(credits[1], FULL);
  assert.deepEqual(credits[2], PARTIAL);
  assert.deepEqual(credits[3], { ...PARTIAL, hymn_number: '3', lyricist: 'पुरानो लेखक' });
  assert.deepEqual(credits[4], SCRIPTURE);
  assert.deepEqual([credits[5].category, credits[5].copyright_status], ['korus', 'restricted']);

  // The file's own source and category apply to every hymn that names none.
  const own = checkHymnal({ ...creditsBook(), hymnal_source: 'Another Book', category: 'korus' }).hymns;
  assert.deepEqual(own.map((h) => [h.credits.hymnal_source, h.credits.category]),
    [['Another Book', 'korus'], ['Another Book', 'korus'], ['Another Book', 'korus'], ['Another Book', 'scripture'], ['Another Book', 'korus']]);
  assert.equal(checkHymnal(structuredClone(SAMPLE)).hymns[1].credits.hymnal_source, SAMPLE.hymnal_source);
  // A printed number given as a number is kept as text.
  const printed = creditsBook();
  printed.hymns[1].hymn_number = 12;
  assert.equal(checkHymnal(printed).hymns[1].credits.hymn_number, '12');
  // Blank credits count as not given.
  const blank = creditsBook();
  Object.assign(blank.hymns[1], { hymnal_source: '  ', hymn_number: ' ', lyricist: '\t', translator: '   ', copyright_holder: '' });
  assert.deepEqual(checkHymnal(blank).hymns[1].credits, PARTIAL);

  const problems = (edit) => { const d = creditsBook(); edit(d); return checkHymnal(d).problems.join('\n'); };
  assert.match(problems((d) => { d.hymns[1].category = 'psalm'; }), /number 2\): category/);
  assert.match(problems((d) => { d.hymns[1].copyright_status = 'unknown'; }), /number 2\): copyright_status/);
  assert.match(problems((d) => { d.hymns[1].translator = 'x'.repeat(121); }), /number 2\).*translator/);
  assert.match(problems((d) => { d.hymns[1].copyright_holder = 'x'.repeat(201); }), /copyright_holder/);
  assert.match(problems((d) => { d.hymns[1].scripture_reference = { book: 'Matt' }; }), /scripture_reference/);
  assert.match(problems((d) => { d.hymns[1].hymn_number = 'x'.repeat(17); }), /hymn_number/);
  assert.match(problems((d) => { d.category = 'psalm'; }), /^category/m);
  assert.match(problems((d) => { d.hymnal_source = 'x'.repeat(121); }), /hymnal_source/);
  // A hymn with a bad credit is left out, not imported without it.
  const bad = creditsBook();
  bad.hymns[1].copyright_status = 'unknown';
  assert.deepEqual(checkHymnal(bad).hymns.map((h) => h.number), [1, 3, 4, 5]);
});

test('attribution(): the defaults for rows stored before the credits, and nothing for a song with none', () => {
  assert.equal(attribution(null), null);
  assert.equal(attribution({ artist: 'Someone', public_domain: 0 }), null); // a YouTube or church song
  assert.deepEqual(attribution({ artist: 'Someone', public_domain: 1 }), { ...NULLS, copyright_status: 'public_domain', hymnal: null, credit: null });
  const entry = { hymnal_id: 'old-book', number: 7, name: 'Old Book', credit: 'Credit line', license: null, license_url: null };
  assert.deepEqual(attribution({ artist: 'Old Writer', public_domain: 0 }, entry), {
    ...NULLS, hymnal_source: 'Old Book', hymn_number: '7', category: 'bhajan', lyricist: 'Old Writer', copyright_status: 'committee_attributed',
    hymnal: { id: 'old-book', number: 7 }, credit: { text: 'Credit line', license: null, url: null },
  });
  // What the row says wins over the defaults; blank text counts as nothing.
  assert.deepEqual(attribution({ artist: '', public_domain: 0, hymnal_source: '  ', copyright_status: 'restricted', category: 'korus' }, entry),
    { ...NULLS, hymnal_source: 'Old Book', hymn_number: '7', category: 'korus', copyright_status: 'restricted', hymnal: { id: 'old-book', number: 7 }, credit: { text: 'Credit line', license: null, url: null } });
});

test('the footer\'s lines: full, partial and Scripture credits, never "null" or "undefined"', () => {
  const lines = (a, o) => attributionLines(a, o).map((l) => [l.key, l.parts.map(partText).join(' • ')]);
  const NIV = STRINGS.en.attrNivNotice;

  assert.deepEqual(lines(FULL, { language: 'ne' }), [
    ['source', 'Nepali Christiya Bhajan • भजन #१'],
    ['people', 'Words: नमुना लेखक • Translated by Sample Translator'],
    ['rights', '© Sample Publisher • Used by permission'],
  ]);
  assert.deepEqual(lines(PARTIAL, { language: 'ne' }), [
    ['source', 'Nepali Christiya Bhajan • भजन #2'],
    ['rights', 'Credited to the Nepali Christiya Bhajan publishing committee'],
  ]);
  assert.deepEqual(lines({ ...PARTIAL, lyricist: 'पुरानो लेखक' }, { language: 'ne' })[1], ['people', 'Words: पुरानो लेखक']); // a writer, no translator
  assert.deepEqual(lines({ ...PARTIAL, category: 'korus' }, { language: 'ne' })[0], ['source', 'Nepali Christiya Bhajan • कोरस #2']);
  assert.deepEqual(lines(PARTIAL, { language: 'en' })[0], ['source', 'Nepali Christiya Bhajan • Hymn #2']); // the English word for an English hymn
  assert.deepEqual(lines(SCRIPTURE, { language: 'ne' }), [['source', 'Nepali Christiya Bhajan • #4 • मत्ती ६:९-१३'], ['notice', NIV]]);
  assert.deepEqual(lines({ ...NULLS, category: 'scripture', scripture_reference: 'Matt. 6:9-13 (NIV)' }), [['source', 'Matt. 6:9-13 (NIV)'], ['notice', NIV]]);
  // A hymn that quotes Scripture gets its own line for the reference.
  assert.deepEqual(lines({ ...PARTIAL, scripture_reference: 'Matt. 6:9-13' }, { language: 'ne' })[1], ['scripture', 'Scripture: Matt. 6:9-13']);
  assert.deepEqual(lines({ ...NULLS, copyright_status: 'public_domain' }), [['rights', 'Public domain']]);
  assert.deepEqual(lines({ ...NULLS, copyright_status: 'committee_attributed' }), [['rights', STRINGS.en.attrCommitteeNoSource]]);
  assert.deepEqual(lines({ ...NULLS, copyright_status: 'licensed' }), [['rights', 'Used by permission']]);
  assert.deepEqual(lines({ ...PARTIAL, copyright_status: 'restricted' }, { language: 'ne' }), [['source', 'Nepali Christiya Bhajan • भजन #2'], ['held', STRINGS.en.attrRestricted]]);
  assert.deepEqual(attributionLines(null), []);
  assert.deepEqual(attributionLines({ ...NULLS }), []);

  // Names keep their own language for screen readers; the words around them are the interface's.
  const people = attributionLines(FULL, { language: 'ne' }).find((l) => l.key === 'people').parts;
  assert.deepEqual(people.map((p) => [p.before, p.text, p.after, p.lang]), [['Words: ', 'नमुना लेखक', '', 'ne'], ['Translated by ', 'Sample Translator', '', null]]);

  // Every mix of present and missing credits reads cleanly.
  const values = { hymnal_source: [null, DEFAULT_HYMNAL_SOURCE], hymn_number: [null, '3'], category: [null, 'bhajan', 'korus', 'scripture'], lyricist: [null, 'नमुना लेखक'], translator: [null, 'Sample Translator'], copyright_status: [null, 'public_domain', 'committee_attributed', 'licensed', 'restricted'], copyright_holder: [null, 'Sample Publisher'], scripture_reference: [null, 'Matt. 6:9-13'] };
  let combos = [{}];
  for (const [k, vs] of Object.entries(values)) combos = combos.flatMap((c) => vs.map((v) => ({ ...c, [k]: v })));
  for (const a of combos) {
    for (const language of [null, 'en', 'ne']) {
      for (const l of attributionLines(a, { language })) {
        assert.ok(l.parts.length > 0, JSON.stringify(a));
        for (const p of l.parts) assert.doesNotMatch(partText(p), /null|undefined|\{|\}|^\s*$|#$/, JSON.stringify(a));
      }
    }
  }

  assert.equal(isNivExcerpt({ copyright_holder: 'Biblica, Inc.' }), true);
  assert.equal(isNivExcerpt({ scripture_reference: 'John 3:16 (NIV)' }), true);
  assert.equal(isNivExcerpt({ scripture_reference: 'John 3:16', copyright_holder: 'Bible Society of Nepal' }), false);
  assert.equal(isNivExcerpt(null), false);
});

let srv;
before(async () => { srv = await startTestServer(); });
after(async () => { delete process.env.EXCLUDE_RESTRICTED_LYRICS; await srv?.close(); });

test('the credits are stored with each hymn and sent wherever the song is read', async () => {
  const store = srv.app.store;
  delete process.env.EXCLUDE_RESTRICTED_LYRICS;
  await importHymnal(store, creditsBook(), { now: 1000 });
  const stored = async (n) => ({ ...(await store.get(`SELECT ${ATTRIBUTION_FIELDS.join(', ')} FROM songs WHERE id = ?`, [hymnSongId('credits-book', n)])) });
  assert.deepEqual(await stored(1), FULL);
  assert.deepEqual(await stored(2), PARTIAL);
  assert.deepEqual(await stored(4), SCRIPTURE);
  // The writer is still the song's artist, as before.
  assert.equal((await store.get('SELECT artist FROM songs WHERE id = ?', [hymnSongId('credits-book', 1)])).artist, 'नमुना लेखक');

  const U = await signup(srv.base, 'credits-reader');
  const book = { hymnal: { id: 'credits-book', number: 1 }, credit: { text: PLACEHOLDER, license: null, url: null } };
  const h1 = await U.get('/api/hymnals/credits-book/hymns/1');
  assert.equal(h1.status, 200, h1.text);
  assert.deepEqual(h1.json.attribution, { ...FULL, ...book });
  assert.deepEqual((await U.get(`/api/songs/${hymnSongId('credits-book', 1)}`)).json.attribution, { ...FULL, ...book });
  const org = (await U.post('/api/orgs', { name: 'Credits Church' })).json.id;
  assert.deepEqual((await U.get(`/api/orgs/${org}/songs/${hymnSongId('credits-book', 1)}`)).json.attribution, { ...FULL, ...book });
  assert.deepEqual((await U.get('/api/hymnals/credits-book/hymns/4')).json.attribution, { ...SCRIPTURE, hymnal: { id: 'credits-book', number: 4 }, credit: book.credit });

  // A song from elsewhere has nothing to credit; one of Ainos's public-domain songs says so.
  const plain = await store.get("SELECT id FROM songs WHERE public_domain = 0 AND org_id IS NULL AND id NOT IN (SELECT song_id FROM hymnal_entries) LIMIT 1");
  assert.ok(plain, "a catalog song from elsewhere"); assert.equal((await U.get(`/api/songs/${plain.id}`)).json.attribution, null);
  const pd = await store.get("SELECT id FROM songs WHERE public_domain = 1 AND id NOT IN (SELECT song_id FROM hymnal_entries) LIMIT 1");
  assert.ok(pd, "a public-domain catalog song"); assert.deepEqual((await U.get(`/api/songs/${pd.id}`)).json.attribution, { ...NULLS, copyright_status: 'public_domain', hymnal: null, credit: null });

  // A hymn stored before the credits existed: its hymnal fills them in.
  const old = hymnSongId('credits-book', 3);
  await store.run(`UPDATE songs SET ${ATTRIBUTION_FIELDS.map((f) => `${f} = NULL`).join(', ')} WHERE id = ?`, [old]);
  assert.deepEqual((await U.get('/api/hymnals/credits-book/hymns/3')).json.attribution, {
    ...NULLS, hymnal_source: 'Credits test book', hymn_number: '3', category: 'bhajan', lyricist: 'पुरानो लेखक', copyright_status: 'committee_attributed',
    hymnal: { id: 'credits-book', number: 3 }, credit: book.credit,
  });
  // Importing the file again writes them.
  const again = await importHymnal(store, creditsBook(), { now: 2000 });
  assert.deepEqual([again.added, again.updated, again.removed], [0, 5, 0]);
  assert.deepEqual(await stored(3), { ...PARTIAL, hymn_number: '3', lyricist: 'पुरानो लेखक' });
});

test('words whose rights are not cleared stay hidden while EXCLUDE_RESTRICTED_LYRICS is on', async () => {
  const store = srv.app.store;
  if (!(await store.get("SELECT id FROM hymnals WHERE id = 'credits-book'"))) await importHymnal(store, creditsBook());
  const U = await signup(srv.base, 'credits-restricted');
  const org = (await U.post('/api/orgs', { name: 'Restricted Church' })).json.id;
  const held = hymnSongId('credits-book', 5);
  const reads = async () => ({
    count: (await U.get('/api/hymnals')).json.find((b) => b.id === 'credits-book')?.entries,
    index: (await U.get('/api/hymnals/credits-book')).json.entries.map((e) => e.number),
    churchIndex: (await U.get(`/api/orgs/${org}/hymnals/credits-book`)).json.entries.map((e) => e.number),
    hymn: (await U.get('/api/hymnals/credits-book/hymns/5')).status,
    next: (await U.get('/api/hymnals/credits-book/hymns/4')).json.next,
    song: (await U.get(`/api/songs/${held}`)).status,
    inChurch: (await U.get(`/api/orgs/${org}/songs/${held}`)).status,
    found: (await U.get('/api/search?q=' + encodeURIComponent('रोकिएको कोरस'))).json.songbook.items.some((s) => s.id === held),
  });
  const hidden = { count: 4, index: [1, 2, 3, 4], churchIndex: [1, 2, 3, 4], hymn: 404, next: null, song: 404, inChurch: 404, found: false };
  const shown = { count: 5, index: [1, 2, 3, 4, 5], churchIndex: [1, 2, 3, 4, 5], hymn: 200, next: 5, song: 200, inChurch: 200, found: true };

  delete process.env.EXCLUDE_RESTRICTED_LYRICS; // on unless turned off
  assert.deepEqual(await reads(), hidden);
  for (const off of ['0', 'false', 'off', 'no']) {
    process.env.EXCLUDE_RESTRICTED_LYRICS = off;
    assert.deepEqual(await reads(), shown, off);
  }
  const h5 = (await U.get('/api/hymnals/credits-book/hymns/5')).json;
  assert.equal(h5.attribution.copyright_status, 'restricted');
  assert.equal(h5.prev, 4);
  for (const on of ['1', 'true', '']) {
    process.env.EXCLUDE_RESTRICTED_LYRICS = on;
    assert.deepEqual(await reads(), hidden, JSON.stringify(on));
  }
  // Cleared: shown again with the flag on.
  await store.run("UPDATE songs SET copyright_status = 'licensed' WHERE id = ?", [held]);
  assert.deepEqual(await reads(), shown);
  delete process.env.EXCLUDE_RESTRICTED_LYRICS;
  await removeHymnal(store, 'credits-book');
});
