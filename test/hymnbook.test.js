// The hymnbook (spec 5.8): Nepali in Roman letters, loading a hymnal from a
// file, the hymnbook routes and who may see what, and a hymn's words on the
// slides in Devanagari, Roman letters or both.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { startTestServer, signup, client } from './helpers.js';
import { romanize, hasDevanagari, inScript, SCRIPTS } from '../public/js/translit.js';
import { checkHymnal, importHymnal, removeHymnal, hymnSongId, HymnalFileError } from '../server/hymnal-import.js';

const SAMPLE = JSON.parse(fs.readFileSync(new URL('./fixtures/hymnal-sample.json', import.meta.url), 'utf8'));
const sample = () => structuredClone(SAMPLE);

test('Nepali in Roman letters', () => {
  const cases = {
    'येशू मेरो प्रभु': 'Yeshu mero prabhu',
    'हल्लेलूयाह': 'Halleluyah',
    'परमेश्वर': 'Parameshwar',
    'गर्छ': 'Garchha',
    'धन्य': 'Dhanya',
    'ख्रीष्ट': 'Khrishta',
    'ज्ञान': 'Gyan',
    'स्वर्ग': 'Swarga',
    'विश्वास': 'Vishwas',
    'जीवन': 'Jivan',
    'म तिमीलाई प्रेम गर्छु।': 'Ma timilai prem garchhu.',
    'भजन १२३': 'Bhajan 123',
    // Endings written onto a word: the stem's last "a" goes as if it stood alone.
    'भजनको': 'Bhajanko',
    'परमेश्वरको': 'Parameshwarko',
    'घरमा': 'Gharma',
    'मानिसहरूलाई': 'Manisharulai',
    'मलाई': 'Malai', // one-syllable stem keeps its "a"
    'खण्डको': 'Khandako', // so does a conjunct
    'आमा': 'Ama', // not an ending: no bare consonant before it
    'आत्मा': 'Atma',
    'गरेको': 'Gareko',
    'Amazing grace': 'Amazing grace',
    '': '',
  };
  for (const [ne, roman] of Object.entries(cases)) assert.equal(romanize(ne), roman, ne);
  assert.equal(hasDevanagari('यो'), true);
  assert.equal(hasDevanagari('Yo 123'), false);
  assert.deepEqual(SCRIPTS, ['devanagari', 'roman', 'both']);
  // inScript: Roman replaces, both adds a Roman line per line, English lines pass through.
  assert.deepEqual(inScript(['यो', 'Hello'], 'roman'), { lines: ['Yo', 'Hello'], roman: null });
  assert.deepEqual(inScript(['यो', 'Hello'], 'both'), { lines: ['यो', 'Hello'], roman: ['Yo', 'Hello'] });
  assert.deepEqual(inScript(['Hello'], 'both'), { lines: ['Hello'], roman: null });
  assert.deepEqual(inScript(['यो'], 'devanagari'), { lines: ['यो'], roman: null });
  assert.deepEqual(inScript(['यो'], null), { lines: ['यो'], roman: null });
});

test('checkHymnal reads the sample file and refuses what it must', () => {
  const ok = checkHymnal(sample());
  assert.deepEqual(ok.problems, []);
  assert.equal(ok.hymnal.id, 'sample-hymnal');
  assert.equal(ok.hymnal.language, 'ne');
  assert.deepEqual(ok.hymns.map((h) => h.number), [1, 2, 5]);
  assert.deepEqual(ok.hymns[0].arrangement, ['V1', 'C', 'V2', 'C']);
  assert.deepEqual(ok.hymns[1].arrangement, ['V1', 'V2', 'V3']);
  assert.deepEqual(ok.hymns[2].arrangement, ['V1', 'C', 'V2', 'C']);
  assert.equal(ok.hymns[1].author, 'नमुना लेखक');
  assert.equal(ok.hymnal.credit, SAMPLE.credit);
  assert.equal(ok.hymnal.license, 'CC BY-NC-ND 4.0');
  assert.equal(ok.hymnal.licenseUrl, 'https://creativecommons.org/licenses/by-nc-nd/4.0/');

  const problems = (edit) => { const d = sample(); edit(d); return checkHymnal(d).problems.join('\n'); };
  assert.match(problems((d) => { delete d.permission; }), /permission/);
  assert.match(problems((d) => { d.permission = '   '; }), /permission/);
  assert.match(problems((d) => { d.language = 'hi'; }), /language/);
  // The credit shown with every hymn is required; the license is optional, its link https only.
  assert.match(problems((d) => { delete d.credit; }), /credit/);
  assert.match(problems((d) => { d.credit = '   '; }), /credit/);
  assert.match(problems((d) => { d.credit = 'x'.repeat(301); }), /credit/);
  assert.equal(checkHymnal({ ...sample(), credit: 'one\nline' }).hymnal.credit, 'one line'); // a single line
  assert.match(problems((d) => { d.license_url = 'javascript:alert(1)'; }), /license_url/);
  assert.match(problems((d) => { d.license_url = 'http://creativecommons.org/licenses/by-nc-nd/4.0/'; }), /license_url/);
  assert.match(problems((d) => { d.license_url = 'https://user:pw@example.com/'; }), /license_url/);
  assert.match(problems((d) => { delete d.license; }), /license: name the license/);
  assert.equal(problems((d) => { delete d.license; delete d.license_url; }), '');
  assert.equal(checkHymnal({ ...sample(), license: '', license_url: '' }).hymnal.licenseUrl, null);
  assert.match(problems((d) => { d.id = 'no spaces allowed'; }), /id:/);
  assert.match(problems((d) => { d.hymns = []; }), /at least one hymn/);
  assert.match(problems((d) => { d.hymns[1].number = 1; }), /appears twice/);
  assert.match(problems((d) => { d.hymns[0].number = 0; }), /number must be/);
  assert.match(problems((d) => { d.hymns[0].number = '1'; }), /number must be/);
  assert.match(problems((d) => { d.hymns[0].lyrics = '   '; }), /lyrics/);
  assert.match(problems((d) => { d.hymns[0].title = ''; }), /title/);
  assert.match(problems((d) => { d.hymns[0].lyrics = Array.from({ length: 20 }, (_, i) => `हरफ ${i}`).join('\n'); }), /more than 16 lines/);
  assert.deepEqual(checkHymnal(null).problems, ['The file must hold one JSON object']);
  // Without an id, one is made from the name (and the church), the same every time.
  const noId = () => { const d = sample(); delete d.id; return d; };
  assert.equal(checkHymnal(noId()).hymnal.id, checkHymnal(noId()).hymnal.id);
  assert.notEqual(checkHymnal(noId()).hymnal.id, checkHymnal(noId(), { orgId: 'o-1' }).hymnal.id);
  // A hymn's song id depends on the hymnal and the number only.
  assert.equal(hymnSongId('sample-hymnal', 2), hymnSongId('sample-hymnal', 2));
  assert.notEqual(hymnSongId('sample-hymnal', 2), hymnSongId('sample-hymnal', 3));
  assert.notEqual(hymnSongId('sample-hymnal', 2), hymnSongId('other', 2));
});

let srv;
before(async () => { srv = await startTestServer(); });
after(async () => { await srv?.close(); });

test('the hymnbook: import, open by number, page through, re-import, permission withdrawn', async () => {
  const store = srv.app.store;
  const r = await importHymnal(store, sample(), { now: 1000 });
  assert.deepEqual(r, { id: 'sample-hymnal', name: SAMPLE.name, hymns: 3, added: 3, updated: 0, removed: 0, pending: 0, keptRestricted: 0, wasPublic: false, isPublic: true, heldHidden: false });
  const audit = await store.all("SELECT action FROM audit_log WHERE action = 'hymnal.import' AND target_id = 'sample-hymnal'");
  assert.equal(audit.length, 1);

  // Signed in only.
  const anon = client(srv.base);
  assert.equal((await anon.get('/api/hymnals')).status, 401);
  assert.equal((await anon.get('/api/hymnals/sample-hymnal/hymns/1')).status, 401);

  const U = await signup(srv.base, 'hymnbook-reader');
  assert.deepEqual((await U.get('/api/hymnals')).json, [{ id: 'sample-hymnal', name: SAMPLE.name, language: 'ne', entries: 3 }]);
  const book = (await U.get('/api/hymnals/sample-hymnal')).json;
  assert.deepEqual(book.credit, { text: 'Placeholder words written for Ainos (not a real hymnal).', license: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/' });
  assert.deepEqual(book.entries.map((e) => [e.number, e.title, e.song_id]),
    [[1, 'नमुना भजन एक', hymnSongId('sample-hymnal', 1)], [2, 'नमुना भजन दुई', hymnSongId('sample-hymnal', 2)], [5, 'नमुना भजन पाँच', hymnSongId('sample-hymnal', 5)]]);

  const h2 = (await U.get('/api/hymnals/sample-hymnal/hymns/2')).json;
  assert.equal(h2.number, 2);
  assert.equal(h2.prev, 1);
  assert.equal(h2.next, 5);
  assert.deepEqual(h2.song, { id: hymnSongId('sample-hymnal', 2), title: 'नमुना भजन दुई', artist: 'नमुना लेखक', language: 'ne' });
  assert.deepEqual(h2.sections.map((s) => [s.language, s.label, s.lines.length]), [['ne', 'V1', 2], ['ne', 'V2', 2], ['ne', 'V3', 2]]);
  assert.deepEqual(h2.arrangements.map((a) => a.section_order), [['V1', 'V2', 'V3']]);
  assert.deepEqual(h2.sources, []); // no recording yet: the Listen button says so
  assert.deepEqual(h2.hymnal.credit, { text: 'Placeholder words written for Ainos (not a real hymnal).', license: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/' });
  const h1 = (await U.get('/api/hymnals/sample-hymnal/hymns/1')).json;
  assert.equal(h1.prev, null);
  assert.equal(h1.next, 2);
  assert.equal((await U.get('/api/hymnals/sample-hymnal/hymns/5')).json.next, null);

  assert.equal((await U.get('/api/hymnals/sample-hymnal/hymns/3')).status, 404);
  assert.equal((await U.get('/api/hymnals/sample-hymnal/hymns/0')).status, 400);
  assert.equal((await U.get('/api/hymnals/sample-hymnal/hymns/abc')).status, 400);
  assert.equal((await U.get('/api/hymnals/no-such-book')).status, 404);
  assert.equal((await U.get('/api/hymnals/no-such-book/hymns/1')).status, 404);

  // Importing again keeps the song ids; a hymn left out of the file goes, with its song.
  const again = sample();
  again.hymns = again.hymns.filter((h) => h.number !== 5);
  again.hymns[0].title = 'नमुना भजन एक (नयाँ)';
  const r2 = await importHymnal(store, again, { now: 2000 });
  assert.deepEqual([r2.added, r2.updated, r2.removed], [0, 2, 1]);
  assert.equal((await U.get('/api/hymnals/sample-hymnal/hymns/5')).status, 404);
  assert.equal(await store.get('SELECT id FROM songs WHERE id = ?', [hymnSongId('sample-hymnal', 5)]), undefined);
  assert.equal((await U.get('/api/hymnals/sample-hymnal/hymns/1')).json.song.title, 'नमुना भजन एक (नयाँ)');
  assert.equal((await U.get('/api/hymnals/sample-hymnal/hymns/2')).json.next, null);
  const sections = await store.all('SELECT label FROM song_sections WHERE song_id = ? ORDER BY label', [hymnSongId('sample-hymnal', 1)]);
  assert.deepEqual(sections.map((s) => s.label), ['C', 'V1', 'V2']); // replaced, not doubled

  // Permission withdrawn: the hymnbook disappears, and its words with it wherever a song is read.
  const first = hymnSongId('sample-hymnal', 1);
  const church = (await U.post('/api/orgs', { name: 'Withdrawn Church' })).json.id;
  const sl = (await U.post(`/api/orgs/${church}/setlists`, { name: 'Sunday', service_date: '2026-12-06' })).json.id;
  const hymnItem = { kind: 'song', song_id: first };
  assert.equal((await U.putJson(`/api/orgs/${church}/setlists/${sl}/items`, { items: [hymnItem] })).status, 200);
  const reads = async () => ({
    song: (await U.get(`/api/songs/${first}`)).status,
    scripture: (await U.get(`/api/songs/${first}/scripture`)).status,
    inChurch: (await U.get(`/api/orgs/${church}/songs/${first}`)).status,
    present: (await U.get(`/api/orgs/${church}/songs/${first}/slides`)).status,
    listed: (await U.get(`/api/orgs/${church}/songs`)).json.some((s) => s.id === first),
    slides: (await U.get(`/api/orgs/${church}/setlists/${sl}/slides`)).json.items[0].slides.length > 0,
    missing: (await U.get(`/api/orgs/${church}/setlists/${sl}`)).json.items[0].missing,
    found: (await U.get('/api/search?q=' + encodeURIComponent('नमुना भजन एक'))).json.songbook.items.some((s) => s.id === first),
    foundByWords: (await U.get('/api/search?q=' + encodeURIComponent('पहिलो पदको'))).json.songbook.items.some((s) => s.id === first),
  });
  assert.deepEqual(await reads(), { song: 200, scripture: 200, inChurch: 200, present: 200, listed: true, slides: true, missing: false, found: true, foundByWords: true });
  await store.run("UPDATE hymnals SET permission_note = NULL WHERE id = 'sample-hymnal'");
  assert.deepEqual(await reads(), { song: 404, scripture: 404, inChurch: 404, present: 404, listed: false, slides: false, missing: true, found: false, foundByWords: false });
  // The setlist stays editable, and one of Ainos's own hymns doesn't depend on a hymnal that lists it.
  assert.equal((await U.putJson(`/api/orgs/${church}/setlists/${sl}/items`, { items: [hymnItem, { kind: 'text', text: 'Welcome' }] })).status, 200);
  const amazing = (await store.get("SELECT id FROM songs WHERE title = 'Amazing Grace'")).id;
  await store.run("INSERT INTO hymnal_entries (hymnal_id, number, song_id) VALUES ('sample-hymnal', 900, ?)", [amazing]);
  assert.equal((await U.get(`/api/songs/${amazing}`)).status, 200);
  await store.run("DELETE FROM hymnal_entries WHERE hymnal_id = 'sample-hymnal' AND number = 900");
  assert.deepEqual((await U.get('/api/hymnals')).json, []);
  assert.equal((await U.get('/api/hymnals/sample-hymnal')).status, 404);
  assert.equal((await U.get('/api/hymnals/sample-hymnal/hymns/1')).status, 404);

  // Removing it takes its songs and entries and clears any church's choice of it.
  const org = (await U.post('/api/orgs', { name: 'Hymnbook Church' })).json.id;
  await store.run("UPDATE hymnals SET permission_note = 'test' WHERE id = 'sample-hymnal'");
  assert.equal((await U.patch(`/api/orgs/${org}`, { hymnal_id: 'sample-hymnal' })).status, 200);
  const gone = await removeHymnal(store, 'sample-hymnal');
  assert.deepEqual(gone, { id: 'sample-hymnal', name: SAMPLE.name, songs: 2 });
  assert.equal(await store.get("SELECT id FROM hymnals WHERE id = 'sample-hymnal'"), undefined);
  assert.equal((await store.get("SELECT count(*) AS n FROM hymnal_entries WHERE hymnal_id = 'sample-hymnal'")).n, 0);
  assert.equal(await store.get('SELECT id FROM songs WHERE id = ?', [hymnSongId('sample-hymnal', 1)]), undefined);
  assert.equal((await store.get('SELECT hymnal_id FROM orgs WHERE id = ?', [org])).hymnal_id, null);
  await assert.rejects(removeHymnal(store, 'sample-hymnal'), HymnalFileError);
});

test("a church's own hymnal: only its members see it, and it can't change hands", async () => {
  const store = srv.app.store;
  const A = await signup(srv.base, 'hymnbook-church-a');
  const B = await signup(srv.base, 'hymnbook-church-b');
  const orgA = (await A.post('/api/orgs', { name: 'Church A' })).json.id;
  const orgB = (await B.post('/api/orgs', { name: 'Church B' })).json.id;
  const own = { ...sample(), id: 'church-a-book', name: 'Church A book' };
  await importHymnal(store, own, { orgId: orgA });

  assert.deepEqual((await A.get('/api/hymnals')).json.map((x) => x.id), ['church-a-book']);
  assert.equal((await A.get('/api/hymnals/church-a-book/hymns/1')).status, 200);
  assert.deepEqual((await B.get('/api/hymnals')).json, []);
  assert.equal((await B.get('/api/hymnals/church-a-book')).status, 404);
  assert.equal((await B.get('/api/hymnals/church-a-book/hymns/1')).status, 404);
  // Its songs are the church's.
  assert.equal((await store.get('SELECT org_id FROM songs WHERE id = ?', [hymnSongId('church-a-book', 1)])).org_id, orgA);
  // The org hymnal index, for the setlist picker.
  const idx = await A.get(`/api/orgs/${orgA}/hymnals/church-a-book`);
  assert.equal(idx.status, 200);
  assert.deepEqual(idx.json.entries.map((e) => e.number), [1, 2, 5]);
  assert.equal((await B.get(`/api/orgs/${orgB}/hymnals/church-a-book`)).status, 404);
  assert.equal((await B.get(`/api/orgs/${orgA}/hymnals/church-a-book`)).status, 404);

  // The same id can't be imported for another church, or for everyone.
  await assert.rejects(importHymnal(store, own, { orgId: orgB }), HymnalFileError);
  await assert.rejects(importHymnal(store, own), HymnalFileError);
  await assert.rejects(importHymnal(store, { ...own, id: 'x-book' }, { orgId: 'no-such-church' }), HymnalFileError);
  await removeHymnal(store, 'church-a-book');
});

test('a hymn on the slides: Devanagari, Roman letters or both, numbered without picking a hymnal', async () => {
  const store = srv.app.store;
  await importHymnal(store, { ...sample(), id: 'slides-book', name: 'Slides book' });
  const A = await signup(srv.base, 'hymnbook-slides');
  const org = (await A.post('/api/orgs', { name: 'Slides Church' })).json.id;
  const sl = (await A.post(`/api/orgs/${org}/setlists`, { name: 'Sunday', service_date: '2026-11-29' })).json.id;
  const hymn1 = hymnSongId('slides-book', 1);
  const items = (script) => ({ items: [{ kind: 'song', song_id: hymn1, ...(script === undefined ? {} : { script }) }] });
  const put = (body) => A.putJson(`/api/orgs/${org}/setlists/${sl}/items`, body);
  const deck = async () => (await A.get(`/api/orgs/${org}/setlists/${sl}/slides`)).json.items[0];

  // The org's picker index lists the global hymnal, with its credit.
  const pickIdx = (await A.get(`/api/orgs/${org}/hymnals/slides-book`)).json;
  assert.deepEqual(pickIdx.entries.map((e) => e.number), [1, 2, 5]);
  assert.deepEqual(pickIdx.credit, { text: 'Placeholder words written for Ainos (not a real hymnal).', license: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/' });

  // No script: Devanagari, four lines a slide, "Hymn 1" though the church picked no hymnal.
  let saved = await put(items());
  assert.equal(saved.status, 200, saved.text);
  assert.equal(saved.json.items[0].script, null);
  assert.equal(saved.json.items[0].nepali, true);
  let d = await deck();
  assert.equal(d.hymnNumber, 1);
  assert.deepEqual(d.credit, { text: 'Placeholder words written for Ainos (not a real hymnal).', license: 'CC BY-NC-ND 4.0', url: 'https://creativecommons.org/licenses/by-nc-nd/4.0/' }); // for the title slide's foot
  assert.equal(d.title, 'नमुना भजन एक');
  assert.equal(d.script, null);
  assert.equal(d.titleRoman, undefined);
  assert.ok(d.slides.every((s) => s.roman === undefined && s.lines.every(hasDevanagari)));
  assert.equal(d.slides[0].lines.length, 4);

  // Roman: every line (and the title) in Roman letters.
  saved = await put(items('roman'));
  assert.equal(saved.json.items[0].script, 'roman');
  d = await deck();
  assert.equal(d.script, 'roman');
  assert.equal(d.title, 'Namuna bhajan ek');
  assert.ok(d.slides.every((s) => s.roman === undefined && !s.lines.some(hasDevanagari)));
  assert.equal(d.slides[0].lines[0], romanize('यो पहिलो पदको पहिलो हरफ हो'));

  // Both: Devanagari lines, each with its Roman line, three lines a slide.
  saved = await put(items('both'));
  assert.equal(saved.json.items[0].script, 'both');
  d = await deck();
  assert.equal(d.title, 'नमुना भजन एक');
  assert.equal(d.titleRoman, 'Namuna bhajan ek');
  assert.ok(d.slides.length > 0);
  for (const s of d.slides) {
    assert.ok(s.lines.length <= 3, `${s.label}: ${s.lines.length} lines`);
    assert.equal(s.roman.length, s.lines.length);
    s.lines.forEach((l, i) => assert.equal(s.roman[i], romanize(l)));
  }
  // Same sections in the same order as with Devanagari, just split smaller.
  assert.deepEqual([...new Set(d.slides.map((s) => s.label))], ['V1', 'C', 'V2']);

  // The script is checked; empty means none.
  assert.equal((await put(items('latin'))).status, 400);
  assert.equal((await put(items(42))).status, 400);
  assert.equal((await put(items(''))).json.items[0].script, null);

  // An English song: no Nepali, so a script changes nothing on its slides.
  const en = await A.post(`/api/orgs/${org}/songs`, { title: 'Morning song', text: 'Verse 1\nMorning has come\nPraise the Lord' });
  assert.equal(en.status, 201, en.text);
  saved = await put({ items: [{ kind: 'song', song_id: en.json.id, script: 'both' }] });
  assert.equal(saved.json.items[0].nepali, false);
  d = await deck();
  assert.equal(d.script, null);
  assert.ok(d.slides.every((s) => s.roman === undefined));
  assert.equal(d.credit, undefined); // not a hymnal's song: no credit

  // A hymnal from before credits (or added by hand): no credit, nothing breaks.
  await store.run("UPDATE hymnals SET credit = NULL WHERE id = 'slides-book'");
  await put(items('both'));
  d = await deck();
  assert.equal(d.hymnNumber, 1);
  assert.equal(d.credit, undefined);
  assert.equal((await A.get(`/api/orgs/${org}/hymnals/slides-book`)).json.credit, null);
  await removeHymnal(store, 'slides-book');
});
