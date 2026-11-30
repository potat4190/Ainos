import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { searchScore, Catalog } from '../server/catalog.js';
import { sqliteStore } from '../server/store.js';
import { fold, searchText, sectionText } from '../server/util.js';
import { queryThemes, lyricMatch } from '../server/search.js';
import { THEMES, THEME_WORDS } from '../server/songs.js';
import { USFM_BOOKS } from '../server/validate.js';
import { parseReference, parseSongReferences, bookCode, referenceName, overlaps, BOOK_NAMES } from '../public/js/bible-ref.js';
import { STRINGS } from '../public/js/i18n.js';
import { HYMN_IDS } from '../scripts/generate.js';
import { HYMNS } from '../scripts/hymns.js';
import { startTestServer, signup, client } from './helpers.js';

test('folding drops Latin accents and case but keeps marks that change a word', () => {
  assert.equal(fold('Café Ünïcode'), 'cafe unicode');
  assert.equal(fold('ＡＢＣ'), 'abc', 'full-width letters');
  assert.notEqual(fold('राम'), fold('रम'), 'Devanagari vowel signs are kept');
  assert.notEqual(fold('が'), fold('か'), 'Japanese dakuten are kept');
  assert.equal(fold('ｶﾞ'), 'ガ', 'half-width katakana becomes the full-width letter');
  assert.equal(fold('पर्\u200dयो\u200c'), fold('पर्यो'), 'the invisible joiners some keyboards type are dropped');
});

test('search terms match whole words, vowel signs included', () => {
  assert.ok(searchScore(['cafe'], 'Café del Mar', '') > 0);
  assert.equal(searchScore(['रम'], 'राम', ''), 0);
  assert.ok(searchScore(['राम'], 'रामायण', '') > 0, 'a Devanagari prefix matches');
  assert.equal(searchScore(['か'], 'がんばれ', ''), 0);
  assert.ok(searchScore(['がん'], 'がんばれ', '') > 0);
});

test('an older database gets the folded column, and its rows stay searchable until the app fills it in', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainos-search-'));
  const file = path.join(dir, 'ainos.db');
  const old = new DatabaseSync(file);
  old.exec("CREATE TABLE search_index (kind TEXT NOT NULL, ref_id TEXT NOT NULL, title TEXT NOT NULL, subtitle TEXT NOT NULL DEFAULT '', PRIMARY KEY (kind, ref_id))");
  old.exec("INSERT INTO search_index VALUES ('playlist', 'p1', 'Morning Café', 'Songs for sunrise')");
  old.close();
  const store = sqliteStore(file);
  try {
    await store.run("INSERT INTO playlists (id, owner_id, name, description, color, is_public, created_at, updated_at) VALUES ('p1', NULL, 'Morning Café', 'Songs for sunrise', '#000000', 1, 0, 0)");
    const catalog = new Catalog(store);
    const found = async (q) => (await catalog.search(q)).playlists.map((p) => p.id);
    assert.deepEqual(await found('cafe'), ['p1'], 'rows without folded text are still candidates');
    assert.equal(await catalog.foldMissing(), 1);
    assert.equal((await store.get("SELECT folded FROM search_index WHERE ref_id = 'p1'")).folded, searchText('Morning Café', 'Songs for sunrise'));
    assert.deepEqual(await found('cafe'), ['p1'], 'and are found through it afterwards');
    assert.deepEqual(await found('sunset'), []);
    assert.equal(await catalog.foldMissing(), 0, 'nothing left to fill in');
  } finally {
    await store.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- Bible references, as people write them ----------------

test('Bible references are read as people write them, in English and Nepali', () => {
  const cases = {
    'Psalm 23': 'PSA.23', 'psalms 23': 'PSA.23', 'ps. 23:1-3': 'PSA.23.1-3', 'PSA.23.1-4': 'PSA.23.1-4', '1 Cor 13:4-7': '1CO.13.4-7', '1cor 13': '1CO.13',
    '1st Corinthians 13': '1CO.13', 'I John 4': '1JN.4', 'II Kings 2': '2KI.2', 'first john 4:8': '1JN.4.8', 'Phil 4:6–7': 'PHP.4.6-7', 'philem 6': 'PHM.1.6',
    'John 3:16': 'JHN.3.16', 'romans 12 1': 'ROM.12.1', 'jude 3': 'JUD.1.3', 'Jude 3-5': 'JUD.1.3-5', 'Philemon 4–7': 'PHM.1.4-7', '3 John 2-4': '3JN.1.2-4', 'Is 40': 'ISA.40', 'is 40:31': 'ISA.40.31', 'song of solomon 2': 'SNG.2', 'Rev 22': 'REV.22',
    'भजनसंग्रह २३:१': 'PSA.23.1', '१ यूहन्ना ४:८': '1JN.4.8', 'रोमी १२:१': 'ROM.12.1',
  };
  for (const [q, usfm] of Object.entries(cases)) assert.equal(parseReference(q), usfm, q);
  for (const q of ['', '23', 'mark', 'hymn 23', 'भजन २३', 'jo 3', 'psalm 23-24', 'jude 5-3', 'amazing grace 2', 'carry my cross', 'psalm 0', 'psalm 23:4-2', 'x'.repeat(500), null, undefined]) {
    assert.equal(parseReference(q), null, String(q));
  }
  for (const book of USFM_BOOKS) {
    assert.equal(bookCode(BOOK_NAMES[book]), book, 'every book is known by its name');
    assert.equal(parseReference(referenceName(`${book}.1.2-3`)), `${book}.1.2-3`, 'and a name reads back');
  }
  assert.ok(overlaps('PSA.23', 'PSA.23.1') && overlaps('PSA.23.1-3', 'PSA.23.3-5'));
  assert.ok(!overlaps('PSA.2', 'PSA.23') && !overlaps('PSA.23.1', 'PSA.23.2') && !overlaps('PSA.23', 'ISA.23'));
});

test('a song’s Scripture as an admin writes it: one passage a line, a section before a colon', () => {
  assert.deepEqual(parseSongReferences('Psalm 23\n\n v2: Romans 12:1-2 \nC:PHP.4.6\n'), {
    references: [{ usfm: 'PSA.23', section_label: null }, { usfm: 'ROM.12.1-2', section_label: 'V2' }, { usfm: 'PHP.4.6', section_label: 'C' }], bad: [],
  });
  assert.deepEqual(parseSongReferences('grace\nX1: Psalm 2\nPsalm 1'), { references: [{ usfm: 'PSA.1', section_label: null }], bad: ['grace', 'X1: Psalm 2'] });
  assert.deepEqual(parseSongReferences(null), { references: [], bad: [] });
});

test('themes are found by name, by other words for them, and as they are typed', () => {
  assert.deepEqual(queryThemes('Advent'), ['advent']);
  assert.deepEqual(queryThemes('christmas songs'), ['christmas']);
  assert.deepEqual(queryThemes('holy spirit'), ['pentecost']);
  assert.deepEqual(queryThemes('धन्यवाद'), ['thanksgiving']);
  assert.ok(queryThemes('thanksg').includes('thanksgiving'));
  assert.deepEqual(queryThemes('Lord’s Supper'), queryThemes("lord's supper"));
  assert.ok(queryThemes('lord’s supper').includes('communion'), 'with or without its apostrophe');
  assert.deepEqual(queryThemes('christmas hymns'), ['christmas']);
  assert.ok(queryThemes('holy sp').includes('pentecost') && !queryThemes('holy').includes('pentecost'), 'a whole word is not the start of a longer name');
  for (const q of ['', 'ad', 'adv', 'carry my cross', 'song', 'hymns', 'themes']) assert.deepEqual(queryThemes(q), [], q);
  for (const theme of THEMES) assert.ok(STRINGS.en[`theme_${theme}`], `a name for ${theme}`);
  for (const theme of Object.keys(THEME_WORDS)) assert.ok(THEMES.includes(theme), theme);
});

test('a line of a song: words in a row first, then one line, then one section', () => {
  const lines = ['Morning comes with light,', "the fields don't sleep tonight"];
  assert.deepEqual(lyricMatch(['morning', 'comes', 'with'], lines), { rank: 3, line: lines[0] });
  assert.equal(lyricMatch(['light', 'the', 'fie'], lines).rank, 3, 'across a line break, the last word half typed');
  assert.equal(lyricMatch(['don', 't', 'sleep'], lines).line, lines[1], 'apostrophes do not matter');
  assert.deepEqual(lyricMatch(['light', 'morning'], lines), { rank: 2, line: lines[0] });
  assert.equal(lyricMatch(['morning', 'sleep'], lines).rank, 1);
  assert.equal(lyricMatch(['morning', 'rain'], lines).rank, 0);
  assert.equal(lyricMatch(['ight'], lines).rank, 0, 'a word is matched from its start');
  assert.equal(lyricMatch([], lines).rank, 0);
  const ne = ['येशू मेरो प्रभु'];
  assert.deepEqual(lyricMatch(['yeshu', 'mero'], ne), { rank: 3, line: ne[0] }, 'Nepali words typed in Roman letters');
  assert.equal(lyricMatch(['येशू', 'मेरो'], ne).rank, 3);
});

// ---------------- through the API ----------------

let srv, admin, outsider, orgId;
before(async () => {
  srv = await startTestServer();
  admin = await signup(srv.base, 'search-admin');
  outsider = await signup(srv.base, 'search-outsider');
  orgId = (await admin.post('/api/orgs', { name: 'Search Church' })).json.id;
});
after(() => srv?.close());

const find = async (c, q) => {
  const r = await c.get(`/api/search?q=${encodeURIComponent(q)}`);
  assert.equal(r.status, 200, r.text);
  return r.json;
};

test('a hymn is found by a line of its words, by Scripture and by theme, after the songs found by title', async () => {
  const hymn = HYMNS.find((x) => x.slug === 'amazing-grace');
  const id = HYMN_IDS.song(hymn.slug);
  const line = (await find(admin, 'saved a wretch')).songs.items.find((s) => s.id === id);
  assert.equal(line.match.kind, 'lyrics');
  assert.match(line.match.text, /wretch/);
  assert.equal(line.sources[0].playback, 'native', 'and it plays from there');
  assert.equal((await find(admin, 'amazing grace')).songs.items.find((s) => s.id === id).match, undefined, 'found by title: no match note');

  const withRef = HYMNS.find((x) => x.scripture?.length);
  const byRef = (await find(admin, referenceName(withRef.scripture[0]))).songs.items.find((s) => s.id === HYMN_IDS.song(withRef.slug));
  assert.deepEqual(byRef.match, { kind: 'scripture', text: referenceName(withRef.scripture[0]) });

  const theme = hymn.themes[0];
  const byTheme = (await find(admin, theme)).songs.items;
  assert.ok(byTheme.some((s) => s.id === id || s.match?.kind === 'theme'), theme);
  const order = byTheme.map((s) => Boolean(s.match));
  assert.deepEqual(order, [...order].sort(), 'songs found by title come first');

  const browse = (await admin.get('/api/browse/genres')).json;
  assert.ok(browse.themes.some((x) => x.theme === theme && x.songs > 0));
  for (const x of browse.themes) assert.ok(THEMES.includes(x.theme));
});

test('a church song is found by its title and its words, by that church only', async () => {
  const song = (await admin.post(`/api/orgs/${orgId}/songs`, { title: 'Zebulun Rising', artist: 'Our Choir', text: 'Verse 1\nBy quiet zephyr rivers\nWe wait upon Your word' })).json;
  for (const [q, match] of [['zebulun', null], ['our choir zeb', null], ['quiet zephyr', { kind: 'lyrics', text: 'By quiet zephyr rivers' }], ['rivers we wait', { kind: 'lyrics', text: 'By quiet zephyr rivers' }]]) {
    const mine = await find(admin, q);
    const hit = mine.songbook.items.find((s) => s.id === song.id);
    assert.deepEqual({ ...hit }, { id: song.id, name: 'Zebulun Rising', artist: { name: 'Our Choir' }, language: 'en', match, hymnal: null, org: { id: orgId, name: 'Search Church' } }, q);
    assert.ok(!mine.songs.items.some((s) => s.id === song.id), 'a song without a recording is not among the playable ones');
    const theirs = await find(outsider, q);
    assert.ok(!JSON.stringify(theirs).includes(song.id), q);
    assert.ok(!JSON.stringify(theirs).includes('zephyr'), q);
  }
  // A church's own words of a shared song are found by that church only, too.
  const grace = HYMN_IDS.song('amazing-grace');
  await admin.putJson(`/api/orgs/${orgId}/songs/${grace}/lyrics`, { language: 'en', text: 'Verse 1\nOur quetzal verse of grace' });
  assert.equal((await find(admin, 'quetzal verse')).songs.items.find((s) => s.id === grace).match.text, 'Our quetzal verse of grace');
  assert.ok(!JSON.stringify(await find(outsider, 'quetzal verse')).includes('quetzal verse of'));
  // A member finds them from the moment they join until they are removed.
  const store = srv.app.store;
  const { id: userId } = await store.get('SELECT id FROM users WHERE username = ?', ['search-outsider']);
  await store.run("INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, 'member', 1)", [orgId, userId]);
  assert.equal((await find(outsider, 'quiet zephyr')).songbook.items[0].id, song.id);
  assert.equal((await admin.del(`/api/orgs/${orgId}/members/${userId}`)).status, 200);
  assert.deepEqual((await find(outsider, 'quiet zephyr')).songbook.items, []);
});

test('hymns are found by number, title and words once their hymnal is open, in both scripts', async () => {
  const store = srv.app.store;
  const now = Date.now();
  await store.run("INSERT INTO hymnals (id, name, language, org_id, permission_note, created_at) VALUES ('search-hymnal', 'Search Bhajan', 'ne', NULL, NULL, ?)", [now]);
  await store.run("INSERT INTO songs (id, title, artist, language, ccli_number, public_domain, org_id, created_by, created_at, updated_at) VALUES ('search-hymn', 'येशू मेरो गोठालो', '', 'ne', NULL, 0, NULL, NULL, ?, ?)", [now, now]);
  const lines = ['येशू मेरो गोठालो', 'मलाई अगुवाइ गर्नुहुन्छ'];
  await store.run("INSERT INTO song_sections (id, song_id, language, label, lines, folded, org_id) VALUES ('search-sec', 'search-hymn', 'ne', 'V1', ?, ?, NULL)", [lines.join('\n'), sectionText(lines)]);
  await store.run("INSERT INTO hymnal_entries (hymnal_id, number, song_id) VALUES ('search-hymnal', 977, 'search-hymn')");
  const queries = ['977', 'भजन ९७७', 'hymn 977', 'गोठालो', 'मलाई अगुवाइ', 'yeshu mero gothalo'];
  for (const q of queries) assert.ok(!JSON.stringify(await find(outsider, q)).includes('search-hymn'), `hidden without a permission note: ${q}`);
  await store.run("UPDATE hymnals SET permission_note = 'Letter on file' WHERE id = 'search-hymnal'");
  for (const q of queries) {
    const hit = (await find(outsider, q)).songbook.items[0];
    assert.equal(hit?.id, 'search-hymn', q);
    assert.deepEqual(hit.hymnal, { id: 'search-hymnal', name: 'Search Bhajan', number: 977 });
    assert.equal(hit.org, null);
  }
  assert.equal((await find(outsider, 'malai aguvai')).songbook.items[0].match.text, lines[1], 'the line as it is written');
  assert.equal((await find(outsider, 'yeshu mero gothalo')).songbook.items[0].match, null, 'its title, in Roman letters');
});

test('wildcards and odd queries find nothing extra and never fail', async () => {
  for (const q of ['%', '_', '%%%', "'", '"; DROP TABLE songs', '%_%_%', '[a-z]', 'a', '!!!', '   ']) {
    const r = await find(admin, q);
    assert.ok(Array.isArray(r.songbook.items) && Array.isArray(r.songs.items), q);
    if (/^[%_'\s!]+$/.test(q)) assert.deepEqual([r.songs.items, r.songbook.items], [[], []], q);
  }
});

test('a hymn or church song is found by its title however it is typed', async () => {
  const make = async (title, language) => (await admin.post(`/api/orgs/${orgId}/songs`, { title, language, text: 'Verse 1\nUnrelated xylophone words' })).json.id;
  const noel = await make('Noël Quäntum', 'en');
  const raja = await make('राजाहरूका राजा', 'ne');
  for (const [q, id] of [['noel quantum', noel], ['NOËL', noel], ['quant', noel], ['राजाहरूका', raja], ['rajaharuka raja', raja], ['rajaharu', raja]]) {
    const hit = (await find(admin, q)).songbook.items.find((s) => s.id === id);
    assert.ok(hit, q);
    assert.equal(hit.match, null, `${q}: by its title`);
    assert.ok(!JSON.stringify(await find(outsider, q)).includes(id), q);
  }
});

test('a theme finds a song whose title and words don’t say it', async () => {
  const id = HYMN_IDS.song('amazing-grace');
  const store = srv.app.store;
  const used = new Set((await store.all('SELECT DISTINCT theme FROM song_themes')).map((x) => x.theme));
  const theme = THEMES.find((x) => !used.has(x));
  assert.ok(!(await find(admin, theme)).songs.items.some((s) => s.id === id), theme);
  await store.run('INSERT INTO song_themes (song_id, theme) VALUES (?, ?)', [id, theme]);
  assert.deepEqual((await find(admin, theme)).songs.items.find((s) => s.id === id)?.match, { kind: 'theme', text: theme });
  await store.run('DELETE FROM song_themes WHERE song_id = ? AND theme = ?', [id, theme]);
});

test('the song that sings the very line comes back however many songs hold its words', async () => {
  const store = srv.app.store;
  const now = Date.now();
  const song = (i) => `many-${String(i).padStart(4, '0')}`;
  const add = async (i, lines) => {
    await store.run("INSERT INTO songs (id, title, artist, language, ccli_number, public_domain, org_id, created_by, created_at, updated_at) VALUES (?, ?, '', 'en', NULL, 1, NULL, NULL, ?, ?)", [song(i), `Filler ${i}`, now, now]);
    await store.run("INSERT INTO song_sections (id, song_id, language, label, lines, folded, org_id) VALUES (?, ?, 'en', 'V1', ?, ?, NULL)", [`many-sec-${i}`, song(i), lines.join('\n'), sectionText(lines)]);
  };
  for (let i = 0; i < 450; i++) await add(i, ['Wumpus before the blorb', 'and the quafle after']);
  await add(9999, ['Quafle wumpus blorb, we sing']);
  const r = await find(admin, 'quafle wumpus blorb');
  assert.equal([...r.songs.items, ...r.songbook.items][0].id, song(9999));
  assert.ok((await find(admin, 'umpus')).songbook.items.every((s) => !s.id.startsWith('many-')), 'words are matched from their start');
  await store.run("DELETE FROM songs WHERE id LIKE 'many-%'");
});

test('words stored by an older version are made searchable again', async () => {
  const store = srv.app.store;
  const id = HYMN_IDS.song('amazing-grace');
  const before = await store.all('SELECT id, lines, folded FROM song_sections WHERE song_id = ? AND org_id IS NULL ORDER BY id', [id]);
  for (const x of before) {
    assert.equal(x.folded, sectionText(x.lines.split('\n')), 'the generator writes what search reads');
    await store.run('UPDATE song_sections SET folded = ? WHERE id = ?', [searchText(x.lines.replaceAll('\n', ' '), ''), x.id]);
  }
  const { createSearch } = await import('../server/search.js');
  const search = createSearch({ store, catalog: new Catalog(store) });
  assert.ok((await search.foldSections()) >= before.length);
  assert.equal(await search.foldSections(), 0, 'once');
  assert.deepEqual(await store.all('SELECT id, lines, folded FROM song_sections WHERE song_id = ? AND org_id IS NULL ORDER BY id', [id]), before);
});

test('searches are limited per person, and per visit for the shared demo', async () => {
  const c = await signup(srv.base, 'search-busy');
  let last;
  for (let i = 0; i < 121; i++) last = await c.get('/api/search?q=');
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) > 0);
  assert.equal((await outsider.get('/api/search?q=')).status, 200, 'nobody else');
  const [one, two] = [client(srv.base), client(srv.base)];
  for (const d of [one, two]) assert.equal((await d.post('/api/auth/demo', {})).status, 200);
  for (let i = 0; i < 121; i++) last = await one.get('/api/search?q=');
  assert.equal(last.status, 429);
  assert.equal((await two.get('/api/search?q=')).status, 200, 'another visitor of the same demo account');
});
