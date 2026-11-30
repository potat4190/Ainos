// A church's songs page (spec 4.1, 4.2, 5.6): editing and deleting its own
// songs, going back to the shared lyrics, and named arrangements picked per
// setlist item. Every check is also tried from outside the church.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startTestServer, signup, login } from './helpers.js';
import { importHymnal, hymnSongId } from '../server/hymnal-import.js';
import { HYMN_IDS, YOUTUBE_IDS } from '../scripts/generate.js';

let srv, admin, leader, operator, member, outsider, org, orgB;
const db = () => srv.app.store;
const count = async (sql, args) => Number((await db().get(sql, args)).n);
const userId = async (name) => Number((await db().get('SELECT id FROM users WHERE username = ?', [name])).id);
const addMember = async (orgId, username, role) => db().run('INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, ?, 1)', [orgId, await userId(username), role]);
const url = (rest = '', id = org) => `/api/orgs/${id}/songs${rest}`;
// Made-up words (no real song's lyrics in the repository).
const WORDS = 'Verse 1\nOne line here\nTwo lines here\n\nChorus\nSing the chorus\n\nVerse 2\nAnother line\n\nChorus';
const HYMN = HYMN_IDS.song('amazing-grace');

before(async () => {
  srv = await startTestServer();
  for (const n of ['cs-admin', 'cs-leader', 'cs-operator', 'cs-member', 'cs-outsider']) await signup(srv.base, n).then((c) => {
    if (n === 'cs-admin') admin = c; else if (n === 'cs-leader') leader = c; else if (n === 'cs-operator') operator = c; else if (n === 'cs-member') member = c; else outsider = c;
  });
  org = (await admin.post('/api/orgs', { name: 'Hillside', language: 'en' })).json.id;
  orgB = (await outsider.post('/api/orgs', { name: 'Elsewhere' })).json.id;
  for (const r of ['leader', 'operator', 'member']) await addMember(org, `cs-${r}`, r);
});
after(async () => { await srv?.close(); });

const makeSong = async (title = 'Our Song', extra = {}) => (await leader.post(url(), { title, text: WORDS, ...extra })).json;

test('a new song takes a language and a CCLI number; the list and the detail say so', async () => {
  const r = await leader.post(url(), { title: 'हाम्रो गीत', artist: 'A Writer', text: 'पद १\nपहिलो पद', language: 'ne', ccli_number: '1234567' });
  assert.equal(r.status, 201, r.text);
  assert.deepEqual([r.json.language, r.json.ccli_number], ['ne', '1234567']);
  const listed = (await member.get(url())).json.find((s) => s.id === r.json.id);
  assert.deepEqual([listed.org_song, listed.own_lyrics, listed.own_order, listed.ccli_number, listed.language], [true, true, true, '1234567', 'ne']);
  const d = (await member.get(url(`/${r.json.id}`))).json;
  assert.deepEqual([d.title, d.artist, d.language, d.org_song, d.can_edit_song, d.can_edit_lyrics, d.uses, d.hymnal], ['हाम्रो गीत', 'A Writer', 'ne', true, true, true, 0, null]);
  assert.deepEqual(d.sections, [{ language: 'ne', label: 'V1', lines: ['पहिलो पद'], own: true }]);
  assert.deepEqual(d.arrangements.map((a) => [a.name, a.own, a.fixed, a.section_order]), [['Default', true, true, ['V1']]]);
  for (const bad of [{ language: 'hi' }, { ccli_number: 'abc' }, { ccli_number: '12345678901' }, { ccli_number: 5 }]) {
    assert.equal((await leader.post(url(), { title: 'X', text: WORDS, ...bad })).status, 400, JSON.stringify(bad));
  }
  // Catalog songs: the hymns are listed, with nothing of the church's own yet.
  const hymn = (await member.get(url())).json.find((s) => s.id === HYMN);
  assert.deepEqual([hymn.org_song, hymn.own_lyrics, hymn.own_order], [false, false, false]);
  const hd = (await member.get(url(`/${HYMN}`))).json;
  assert.deepEqual([hd.can_edit_song, hd.can_edit_lyrics], [false, true]);
  assert.ok(hd.sections.every((s) => !s.own) && hd.arrangements.every((a) => !a.own && !a.fixed) && hd.sources.length >= 1 && hd.sources[0].name);
});

test('a leader edits a church song’s details; the words follow a corrected language', async () => {
  const song = await makeSong('Wrong Title');
  const r = await leader.patch(url(`/${song.id}`), { title: 'Right Title', artist: 'Someone', ccli_number: '42', language: 'ne' });
  assert.equal(r.status, 200, r.text);
  assert.deepEqual([r.json.title, r.json.artist, r.json.ccli_number, r.json.language], ['Right Title', 'Someone', '42', 'ne']);
  assert.ok(r.json.sections.length === 3 && r.json.sections.every((s) => s.language === 'ne'));
  assert.equal((await leader.patch(url(`/${song.id}`), { ccli_number: '', artist: null })).json.ccli_number, null);
  // A song with words in both languages keeps them where they are: only its main language changes.
  assert.equal((await leader.putJson(url(`/${song.id}/lyrics`), { text: WORDS, language: 'en' })).status, 200);
  const both = (await leader.patch(url(`/${song.id}`), { language: 'en' })).json;
  assert.deepEqual([both.language, [...new Set(both.sections.map((s) => s.language))].sort()], ['en', ['en', 'ne']]);
  for (const bad of [{}, { title: '' }, { title: 'x'.repeat(121) }, { language: 'hi' }, { language: null }, { ccli_number: 'x' }]) {
    assert.equal((await leader.patch(url(`/${song.id}`), bad)).status, 400, JSON.stringify(bad));
  }
  const log = (await admin.get(`/api/orgs/${org}/audit`)).json.entries.find((x) => x.action === 'song.update' && x.details.after.title === 'Right Title');
  assert.equal(log.details.before.title, 'Wrong Title');
});

test('changing lyrics keeps the arrangement’s id, so a setlist that picked it still has it', async () => {
  const song = await makeSong('Kept Order');
  assert.equal((await leader.putJson(url(`/${song.id}/lyrics`), { text: 'Verse 1\nNew words\n\nVerse 2\nMore new words' })).status, 200);
  const d = (await leader.get(url(`/${song.id}`))).json;
  assert.deepEqual(d.arrangements.map((a) => [a.id, a.name, a.section_order]), [[song.arrangement_id, 'Default', ['V1', 'V2']]]);
});

test('deleting a church song removes it from the church’s setlists, and nothing else', async () => {
  const song = await makeSong('Short Lived');
  const keep = await makeSong('Staying');
  const setlist = (await leader.post(`/api/orgs/${org}/setlists`, { name: 'S' })).json.id;
  await leader.putJson(`/api/orgs/${org}/setlists/${setlist}/items`, { items: [{ kind: 'song', song_id: song.id }, { kind: 'song', song_id: keep.id }, { kind: 'song', song_id: song.id }, { kind: 'blank' }] });
  assert.equal((await leader.get(url(`/${song.id}`))).json.uses, 2);
  const r = await leader.del(url(`/${song.id}`));
  assert.deepEqual([r.status, r.json.setlist_items], [200, 2]);
  assert.equal((await leader.get(url(`/${song.id}`))).status, 404);
  assert.ok(!(await leader.get(url())).json.some((s) => s.id === song.id));
  const left = (await leader.get(`/api/orgs/${org}/setlists/${setlist}`)).json.items;
  assert.deepEqual(left.map((i) => [i.kind, i.title]), [['song', 'Staying'], ['blank', '']]);
  assert.equal((await leader.get(`/api/orgs/${org}/setlists/${setlist}/slides`)).status, 200);
  for (const table of ['song_sections', 'song_arrangements']) assert.equal(await count(`SELECT COUNT(*) AS n FROM ${table} WHERE song_id = ?`, [song.id]), 0, table);
  // Catalog songs can't be edited or deleted by a church.
  for (const id of [HYMN, YOUTUBE_IDS.song('eov9K7ALYKk')]) {
    assert.deepEqual([(await admin.patch(url(`/${id}`), { title: 'Mine' })).json.error.code, (await admin.del(url(`/${id}`))).json.error.code], ['not_own_song', 'not_own_song']);
  }
});

test('a church goes back to the shared words of a hymn', async () => {
  const shared = (await leader.get(url(`/${HYMN}`))).json.sections.map((s) => [s.label, s.lines]);
  assert.equal((await leader.putJson(url(`/${HYMN}/lyrics`), { text: 'Verse 1\nOur own words' })).status, 200);
  const own = (await leader.get(url(`/${HYMN}`))).json;
  assert.ok(own.sections.some((s) => s.own) && own.arrangements[0].fixed);
  assert.equal((await leader.del(url(`/${HYMN}/lyrics?language=hi`))).status, 400);
  assert.equal((await leader.del(url(`/${HYMN}/lyrics?language=ne`))).status, 404, 'nothing of its own in Nepali');
  const r = await leader.del(url(`/${HYMN}/lyrics`));
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.json.sections.map((s) => [s.label, s.lines]), shared);
  assert.ok(r.json.arrangements.every((a) => !a.own), 'the order that came with its lyrics went too');
  assert.equal((await leader.del(url(`/${HYMN}/lyrics`))).status, 404);
  const song = await makeSong('Only Words');
  assert.deepEqual([(await leader.del(url(`/${song.id}/lyrics`))).status, (await leader.del(url(`/${song.id}/lyrics`))).json.error.code], [409, 'own_song_lyrics']);
});

test('arrangements: made, renamed, reordered, deleted; the labels, names and limits are checked', async () => {
  const song = await makeSong('Arranged');
  const arr = url(`/${song.id}/arrangements`);
  const made = await leader.post(arr, { name: 'Short', section_order: ['V1', 'C', 'C'] });
  assert.equal(made.status, 201, made.text);
  assert.deepEqual([made.json.name, made.json.section_order, made.json.own, made.json.fixed], ['Short', ['V1', 'C', 'C'], true, false]);
  for (const bad of [{ name: 'A' }, { name: 'A', section_order: [] }, { name: 'A', section_order: 'V1' }, { name: 'A', section_order: ['V9'] }, { name: 'A', section_order: ['nope'] }, { name: 'A', section_order: [1] },
    { name: 'A', section_order: Array(101).fill('V1') }, { name: '', section_order: ['V1'] }, { name: 'x'.repeat(41), section_order: ['V1'] }, { section_order: ['V1'] }]) {
    assert.equal((await leader.post(arr, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  for (const name of ['short', 'SHORT', 'Default', 'default']) {
    const r = await leader.post(arr, { name, section_order: ['V1'] });
    assert.deepEqual([r.status, r.json.error.code], [409, 'name_taken'], name);
  }
  const p = await leader.patch(`${arr}/${made.json.id}`, { name: 'Shorter', section_order: ['C'] });
  assert.deepEqual([p.status, p.json.id, p.json.name, p.json.section_order], [200, made.json.id, 'Shorter', ['C']]);
  assert.equal((await leader.patch(`${arr}/${made.json.id}`, { name: 'shorter' })).json.name, 'shorter', 'its own name in other letters');
  assert.equal((await leader.patch(`${arr}/${made.json.id}`, {})).status, 400);
  assert.equal((await leader.patch(`${arr}/${made.json.id}`, { section_order: ['V9'] })).status, 400);
  // The default order can change, but not its name, and it can't be deleted.
  const fixed = song.arrangement_id;
  assert.deepEqual((await leader.patch(`${arr}/${fixed}`, { section_order: ['C', 'V1'] })).json.section_order, ['C', 'V1']);
  assert.equal((await leader.patch(`${arr}/${fixed}`, { name: 'Mine' })).json.error.code, 'default_arrangement');
  assert.equal((await leader.del(`${arr}/${fixed}`)).json.error.code, 'default_arrangement');
  // A global hymn's own arrangement isn't the church's to change.
  const global = (await leader.get(url(`/${HYMN}`))).json.arrangements[0];
  assert.equal((await leader.patch(url(`/${HYMN}/arrangements/${global.id}`), { section_order: ['V1'] })).status, 404);
  assert.equal((await leader.del(url(`/${HYMN}/arrangements/${global.id}`))).status, 404);
  // Nor does an arrangement of one song answer under another.
  assert.equal((await leader.del(url(`/${HYMN}/arrangements/${made.json.id}`))).status, 404);

  for (let i = 0; i < 18; i++) assert.equal((await leader.post(arr, { name: `N${i}`, section_order: ['V1'] })).status, 201);
  assert.equal((await leader.post(arr, { name: 'One too many', section_order: ['V1'] })).json.error.code, 'limit_reached');
});

test('a setlist item picks an arrangement and a recording; deleting the arrangement goes back to the default order', async () => {
  const slidesOf = async (setlist) => (await operator.get(`/api/orgs/${org}/setlists/${setlist}/slides`)).json.items[0];
  const labels = (item) => item.slides.map((s) => s.label);
  const setlist = (await leader.post(`/api/orgs/${org}/setlists`, { name: 'Picks' })).json.id;
  const items = (extra) => leader.putJson(`/api/orgs/${org}/setlists/${setlist}/items`, { items: [{ kind: 'song', song_id: HYMN, ...extra }] });
  await items({});
  const usual = labels(await slidesOf(setlist));
  const arr = (await leader.post(url(`/${HYMN}/arrangements`), { name: 'Two verses', section_order: ['V1', 'V2'] })).json;
  assert.deepEqual(labels(await slidesOf(setlist)), usual, 'making one changes no setlist by itself');

  const saved = (await items({ arrangement_id: arr.id })).json.items[0];
  assert.equal(saved.arrangement_id, arr.id);
  const own = saved.arrangements.find((a) => a.id === arr.id);
  assert.deepEqual(own, { id: arr.id, name: 'Two verses', own: true });
  assert.ok(saved.arrangements.some((a) => a.name === 'Recording' && !a.own));
  assert.deepEqual([...new Set(labels(await slidesOf(setlist)))], ['V1', 'V2']);
  // A recording: one of the song's own, offered by name.
  assert.ok(saved.sources.length >= 1 && saved.sources.every((s) => s.id && s.name));
  assert.equal((await items({ arrangement_id: arr.id, source_id: saved.sources[0].id })).json.items[0].source_id, saved.sources[0].id);
  assert.equal((await items({ source_id: YOUTUBE_IDS.source('eov9K7ALYKk') })).status, 400, 'another song’s recording');

  assert.equal((await leader.del(url(`/${HYMN}/arrangements/${arr.id}`))).status, 200);
  assert.equal((await leader.get(`/api/orgs/${org}/setlists/${setlist}`)).json.items[0].arrangement_id, null);
  assert.deepEqual(labels(await slidesOf(setlist)), usual);
});

test('who may do it: leaders and admins of that church only', async () => {
  const song = await makeSong('Guarded');
  const arr = (await leader.post(url(`/${song.id}/arrangements`), { name: 'G', section_order: ['V1'] })).json;
  const calls = (id, sid, aid) => [
    ['patch', url(`/${sid}`, id), { title: 'X' }],
    ['del', url(`/${sid}`, id)],
    ['del', url(`/${sid}/lyrics`, id)],
    ['post', url(`/${sid}/arrangements`, id), { name: 'Q', section_order: ['V1'] }],
    ['patch', url(`/${sid}/arrangements/${aid}`, id), { name: 'Q' }],
    ['del', url(`/${sid}/arrangements/${aid}`, id)],
  ];
  for (const [method, path, body] of calls(org, song.id, arr.id)) {
    assert.equal((await member[method](path, body)).status, 403, `member ${method} ${path}`);
    assert.equal((await operator[method](path, body)).status, 403, `operator ${method} ${path}`);
    assert.equal((await outsider[method](path, body)).status, 404, `outsider ${method} ${path}`);
  }
  assert.equal((await outsider.get(url(`/${song.id}`))).status, 404);
  assert.equal((await (await login(srv.base)).get(url(`/${song.id}`))).status, 404, 'listener demo');
  // Reaching another church's song or arrangement through one's own church.
  for (const [method, path, body] of calls(orgB, song.id, arr.id)) assert.equal((await outsider[method](path, body)).status, 404, `through church B: ${method}`);
  assert.equal((await outsider.get(url(`/${song.id}`, orgB))).status, 404);
  const bSetlist = (await outsider.post(`/api/orgs/${orgB}/setlists`, { name: 'B' })).json.id;
  const hymnArr = (await leader.post(url(`/${HYMN}/arrangements`), { name: 'Private', section_order: ['V1'] })).json;
  assert.equal((await outsider.putJson(`/api/orgs/${orgB}/setlists/${bSetlist}/items`, { items: [{ kind: 'song', song_id: HYMN, arrangement_id: hymnArr.id }] })).status, 400, 'another church’s arrangement');
  assert.ok(!(await outsider.get(url(`/${HYMN}`, orgB))).json.arrangements.some((a) => a.name === 'Private'));
  assert.equal((await outsider.del(url(`/${HYMN}/arrangements/${hymnArr.id}`, orgB))).status, 404);
  // Still all there.
  const d = (await leader.get(url(`/${song.id}`))).json;
  assert.deepEqual([d.title, d.arrangements.length], ['Guarded', 2]);
});

test('one song’s slides, without a setlist: for those who may run slides, with their church’s words', async () => {
  const song = await makeSong('Presented');
  const r = await operator.get(url(`/${song.id}/slides`));
  assert.equal(r.status, 200, r.text);
  const { item } = r.json;
  assert.deepEqual([item.id, item.kind, item.title, item.source, item.slides.map((s) => s.label)], [song.id, 'song', 'Presented', null, ['V1', 'C', 'V2', 'C']]);
  const arr = (await leader.post(url(`/${song.id}/arrangements`), { name: 'P', section_order: ['C'] })).json;
  assert.deepEqual((await operator.get(url(`/${song.id}/slides?arrangement=${arr.id}`))).json.item.slides.map((s) => s.label), ['C']);
  assert.equal((await operator.get(url(`/${song.id}/slides?arrangement=nope`))).json.item.slides.length, 4, 'an unknown one: the usual order');
  for (const bad of ['arrangement=a%20b', 'source=%2F', 'script=klingon']) assert.equal((await operator.get(url(`/${song.id}/slides?${bad}`))).status, 400, bad);
  // The church's own words for a hymn, and its recording.
  await leader.putJson(url(`/${HYMN}/lyrics`), { text: 'Verse 1\nThe words we sing' });
  const ours = (await operator.get(url(`/${HYMN}/slides`))).json.item;
  assert.deepEqual([ours.slides.map((s) => s.lines), ours.source.type], [[['The words we sing']], 'track']);
  assert.notDeepEqual((await outsider.get(url(`/${HYMN}/slides`, orgB))).json.item.slides.map((s) => s.lines), ours.slides.map((s) => s.lines));
  await leader.del(url(`/${HYMN}/lyrics`));
  // Nepali words in the script asked for.
  const ne = (await leader.post(url(), { title: 'नेपाली', text: 'पद १\nप्रभु येशू', language: 'ne' })).json;
  const both = (await operator.get(url(`/${ne.id}/slides?script=both`))).json.item;
  assert.ok(both.slides[0].roman?.[0] && both.titleRoman);
  // Roles and churches.
  assert.equal((await member.get(url(`/${song.id}/slides`))).status, 403);
  assert.equal((await outsider.get(url(`/${song.id}/slides`))).status, 404);
  assert.equal((await outsider.get(url(`/${song.id}/slides`, orgB))).status, 404);
  assert.equal((await operator.get(url('/no-such-song/slides'))).status, 404);
});

const hymnal = (extra = {}) => ({ id: 'cs-hymnal', name: 'Test Hymnal', language: 'ne', permission: 'Test permission', credit: 'Test credit', hymns: [{ number: 1, title: 'पहिलो', lyrics: 'पद १\nपहिलो लाइन\n\nपद २\nदोस्रो लाइन' }], ...extra });

test('a hymnal’s words stay the hymnal’s: no edits to a church’s own hymnal, nor to a no-derivatives one', async () => {
  await importHymnal(db(), hymnal({ id: 'cs-own' }), { orgId: org });
  const own = hymnSongId('cs-own', 1);
  const d = (await leader.get(url(`/${own}`))).json;
  assert.deepEqual([d.hymnal, d.can_edit_song, d.can_edit_lyrics], [{ name: 'Test Hymnal', number: 1 }, false, false]);
  for (const [method, path, body] of [['patch', `/${own}`, { title: 'X' }], ['del', `/${own}`], ['putJson', `/${own}/lyrics`, { text: WORDS, language: 'ne' }]]) {
    const r = await leader[method](url(path), body);
    assert.deepEqual([r.status, r.json.error.code], [409, 'hymnal_song'], `${method} ${path}`);
  }
  await importHymnal(db(), hymnal({ id: 'cs-nd', license: 'CC BY-NC-ND 4.0' }));
  const nd = hymnSongId('cs-nd', 1);
  assert.equal((await leader.putJson(url(`/${nd}/lyrics`), { text: WORDS, language: 'ne' })).json.error.code, 'hymnal_song');
  // A license that allows changes, or a church's order of verses, is fine.
  await importHymnal(db(), hymnal({ id: 'cs-by', license: 'CC BY 4.0' }));
  const by = hymnSongId('cs-by', 1);
  assert.equal((await leader.putJson(url(`/${by}/lyrics`), { text: 'पद १\nहाम्रो शब्द', language: 'ne' })).status, 200);
  assert.equal((await leader.post(url(`/${nd}/arrangements`), { name: 'Second verse', section_order: ['V2'] })).status, 201);

  // Importing the hymnal again replaces its own words and keeps what the church added.
  await importHymnal(db(), hymnal({ id: 'cs-by', license: 'CC BY 4.0', hymns: [{ number: 1, title: 'पहिलो', lyrics: 'पद १\nनयाँ लाइन' }] }));
  await importHymnal(db(), hymnal({ id: 'cs-nd', license: 'CC BY-NC-ND 4.0' }));
  const after = (await leader.get(url(`/${by}`))).json;
  assert.deepEqual(after.sections.map((s) => [s.label, s.lines, s.own]), [['V1', ['हाम्रो शब्द'], true], ['V1', ['नयाँ लाइन'], false]]);
  assert.deepEqual((await leader.get(url(`/${nd}`))).json.arrangements.map((a) => a.name), ['Second verse', 'Default']);
});

test('a saved setlist stays editable when something in it has gone', async () => {
  const setlist = (await leader.post(`/api/orgs/${org}/setlists`, { name: 'Left behind' })).json.id;
  const path = `/api/orgs/${org}/setlists/${setlist}`;
  const put = (items) => leader.putJson(`${path}/items`, { items });
  const book = (hymns) => hymnal({ id: 'cs-gone', license: 'CC BY 4.0', hymns });
  const [one, two] = [{ number: 1, title: 'एक', lyrics: 'पद १\nएक लाइन\n\nपद २\nदुई लाइन' }, { number: 2, title: 'दुई', lyrics: 'पद १\nअर्को लाइन' }];
  await importHymnal(db(), book([one, two]));
  const [a, b] = [hymnSongId('cs-gone', 1), hymnSongId('cs-gone', 2)];
  const order = (await leader.get(url(`/${a}`))).json.arrangements.find((x) => x.name === 'Default');
  const source = await db().get("SELECT id FROM song_sources WHERE song_id = ? AND source = 'ainos'", [HYMN]);
  const items = [
    { kind: 'song', song_id: a, arrangement_id: order.id }, { kind: 'song', song_id: b },
    { kind: 'song', song_id: HYMN, source_id: source.id }, { kind: 'text', text: 'Welcome' },
  ];
  assert.equal((await put(items)).status, 200);

  // The hymnal again, without hymn 2: hymn 1's order keeps its id.
  await importHymnal(db(), book([one]));
  let s = (await leader.get(path)).json.items;
  assert.equal(s[0].arrangements.some((x) => x.id === order.id && x.name === 'Default'), true, 'the order keeps its id');
  assert.deepEqual(s.map((x) => !!x.missing), [false, true, false, false]);
  assert.deepEqual((await put([...items].reverse())).json.items.map((x) => x.song_id), [null, HYMN, b, a], 'and the setlist can still be changed');

  // A recording that moved to another song, and an order that is gone: back to the usual ones.
  const other = await makeSong('Elsewhere now');
  await db().run('UPDATE song_sources SET song_id = ? WHERE id = ?', [other.id, source.id]);
  await db().run('DELETE FROM song_arrangements WHERE id = ?', [order.id]);
  s = (await put([...items, { kind: 'blank' }])).json;
  assert.deepEqual(s.items?.map((x) => [x.arrangement_id, x.source_id]), [[null, null], [null, null], [null, null], [null, null], [null, null]]);
  await db().run('UPDATE song_sources SET song_id = ? WHERE id = ?', [HYMN, source.id]);

  // Only what it already held: anything newly sent must be there.
  const fresh = (await leader.post(`/api/orgs/${org}/setlists`, { name: 'Fresh' })).json.id;
  for (const item of [{ kind: 'song', song_id: b }, { kind: 'song', song_id: a, arrangement_id: order.id }, { kind: 'song', song_id: a, source_id: source.id }]) {
    assert.equal((await leader.putJson(`/api/orgs/${org}/setlists/${fresh}/items`, { items: [item] })).status, 400, JSON.stringify(item));
  }
  assert.equal((await put([{ kind: 'song', song_id: HYMN, arrangement_id: order.id }])).status, 400, 'nor a pick saved with another song');
});

test('timings made for another order don’t drive the slides', async () => {
  const source = await db().get("SELECT id FROM song_sources WHERE song_id = ? AND source = 'ainos'", [HYMN]);
  const shown = async (arrangement) => (await operator.get(url(`/${HYMN}/slides${arrangement ? `?arrangement=${arrangement}` : ''}`))).json.item;
  const usual = await shown();
  assert.equal(usual.hasTimings, true, 'the recording’s own order is timed');
  const times = (item) => item.slides.map((s) => s.startMs).filter((ms) => ms !== undefined);
  assert.deepEqual(times(usual), [...times(usual)].sort((x, y) => x - y));
  const back = (await leader.post(url(`/${HYMN}/arrangements`), { name: 'Backwards', section_order: ['V2', 'V1'] })).json;
  const jumpy = await shown(back.id);
  assert.deepEqual([jumpy.hasTimings, times(jumpy)], [false, []]);
  const first = (await leader.post(url(`/${HYMN}/arrangements`), { name: 'First and second', section_order: ['V1', 'V2'] })).json;
  assert.equal((await shown(first.id)).hasTimings, true);
  assert.ok(source);
});

test('words in another language leave the order on the slides alone', async () => {
  const song = await makeSong('Two tongues');
  const before = (await operator.get(url(`/${song.id}/slides`))).json.item.slides.map((s) => s.label);
  assert.equal((await leader.putJson(url(`/${song.id}/lyrics`), { language: 'ne', text: 'पद १\nएउटा लाइन' })).status, 200);
  assert.deepEqual((await operator.get(url(`/${song.id}/slides`))).json.item.slides.map((s) => s.label), before);
  assert.equal((await leader.putJson(url(`/${song.id}/lyrics`), { text: 'Verse 1\nOnly this' })).status, 200);
  assert.deepEqual((await operator.get(url(`/${song.id}/slides`))).json.item.slides.map((s) => s.label), ['V1']);
});

test('a church’s own hymnal without its permission hides its songs from that church too', async () => {
  const own = hymnSongId('cs-own', 1);
  const seen = async () => ({
    list: (await leader.get(url())).json.some((s) => s.id === own),
    song: (await leader.get(url(`/${own}`))).status,
    slides: (await operator.get(url(`/${own}/slides`))).status,
    search: JSON.stringify((await leader.get(`/api/search?q=${encodeURIComponent('पहिलो लाइन')}`)).json).includes(own),
  });
  assert.deepEqual(await seen(), { list: true, song: 200, slides: 200, search: true });
  await db().run("UPDATE hymnals SET permission_note = '' WHERE id = 'cs-own'");
  assert.deepEqual(await seen(), { list: false, song: 404, slides: 404, search: false });
  await db().run("UPDATE hymnals SET permission_note = 'Test permission' WHERE id = 'cs-own'");
  // A hymnal the church may not use doesn't give its name or number away, but its license still holds.
  const nd = hymnSongId('cs-nd', 1);
  await importHymnal(db(), hymnal({ id: 'cs-elsewhere', license: 'CC BY-ND 4.0', hymns: [{ number: 7, title: 'बाहिर', lyrics: 'पद १\nबाहिरको लाइन' }] }), { orgId: orgB });
  const by = hymnSongId('cs-by', 1);
  await db().run("INSERT INTO hymnal_entries (hymnal_id, number, song_id) VALUES ('cs-elsewhere', 99, ?)", [by]);
  const d = (await leader.get(url(`/${by}`))).json;
  assert.deepEqual([d.hymnal, d.can_edit_lyrics], [{ name: 'Test Hymnal', number: 1 }, false]);
  await db().run("DELETE FROM hymnal_entries WHERE hymnal_id = 'cs-elsewhere' AND number = 99");
  assert.ok(nd);
});

test('someone removed while a change was on its way changes nothing', async () => {
  const { orgTx, requireRole } = await import('../server/orgs.js');
  const user = { id: await userId('cs-leader'), username: 'cs-leader' };
  assert.equal((await requireRole(db(), user, org, 'song.edit')).role, 'leader');
  await db().run('DELETE FROM org_members WHERE org_id = ? AND user_id = ?', [org, user.id]);
  let wrote = false;
  const write = () => orgTx(db(), user, org, 'song.edit', () => { wrote = true; });
  await assert.rejects(write(), { status: 404 });
  await addMember(org, 'cs-leader', 'member');
  await assert.rejects(write(), { status: 403 });
  assert.equal(wrote, false);
  await db().run("UPDATE org_members SET role = 'leader' WHERE org_id = ? AND user_id = ?", [org, user.id]);
  await write();
  assert.equal(wrote, true);
});
