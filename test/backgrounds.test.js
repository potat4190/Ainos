// Slide backgrounds (owner's request of 2026-12-10): plain colours and public-domain
// photographs, saved per setlist. Every photograph on disk is in the manifest with its
// credit and a CC0 licence, at 1920×1080 with a 384×216 thumbnail; a setlist only ever
// stores a known background; only those who edit the setlist can change it.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startTestServer, signup } from './helpers.js';
import { COLORS, PHOTOS, DIMS, POSITIONS, SIZES, DEFAULT_STYLE, background, cleanStyle, parseStyle, isDefaultStyle } from '../public/js/backgrounds.js';
import { STRINGS } from '../public/js/i18n.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIR = path.join(ROOT, 'public', 'img', 'backgrounds');

/** A JPEG's [width, height], from its start-of-frame marker. */
function jpegSize(buf) {
  assert.equal(buf.readUInt16BE(0), 0xffd8, 'starts like a JPEG');
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) throw new Error('bad marker');
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [buf.readUInt16BE(i + 7), buf.readUInt16BE(i + 5)];
    i += 2 + len;
  }
  throw new Error('no frame');
}

test('every background photograph is credited, CC0, and on disk at the right size', () => {
  const ids = [...COLORS, ...PHOTOS].map((b) => b.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  assert.equal(COLORS[0].id, 'black', 'black comes first');
  assert.ok(PHOTOS.length >= 10);
  for (const p of PHOTOS) {
    assert.match(p.id, /^[a-z]+(-[a-z]+)*$/);
    assert.equal(p.license, 'CC0 1.0', `${p.id}: only public-domain photographs`);
    assert.match(p.source, /^https:\/\/commons\.wikimedia\.org\/wiki\/File:[^\s/]+$/, `${p.id}: its Commons page`);
    assert.ok(p.author === null || (typeof p.author === 'string' && p.author.trim()), `${p.id}: a photographer or null`);
    assert.equal(p.src, `/img/backgrounds/${p.id}.jpg`);
    assert.equal(p.thumb, `/img/backgrounds/${p.id}-thumb.jpg`);
    const full = fs.readFileSync(path.join(ROOT, 'public', p.src));
    const thumb = fs.readFileSync(path.join(ROOT, 'public', p.thumb));
    assert.deepEqual(jpegSize(full), [1920, 1080], `${p.id}.jpg is 1920×1080`);
    assert.deepEqual(jpegSize(thumb), [384, 216], `${p.id}-thumb.jpg is 384×216`);
    assert.ok(full.length < 700 * 1024, `${p.id}.jpg is under 700 KB`);
    assert.ok(thumb.length < 40 * 1024, `${p.id}-thumb.jpg is under 40 KB`);
  }
  // Nothing on disk that the manifest (and so the copyright page) doesn't credit.
  const expected = PHOTOS.flatMap((p) => [`${p.id}.jpg`, `${p.id}-thumb.jpg`]).sort();
  assert.deepEqual(fs.readdirSync(DIR).sort(), expected);
});

test('every background and darkness has a name in the interface, and every colour a stylesheet rule', () => {
  for (const b of [...COLORS, ...PHOTOS]) assert.ok(STRINGS.en[b.nameKey], `${b.nameKey} is a string`);
  for (const d of DIMS) assert.ok(STRINGS.en[`prBgDim_${d}`], `prBgDim_${d} is a string`);
  const css = fs.readFileSync(path.join(ROOT, 'public', 'css', 'present.css'), 'utf8');
  for (const c of COLORS.filter((x) => x.id !== 'black')) assert.match(css, new RegExp(`\\.stage-bg\\[data-bg="${c.id}"\\] \\{ background:`), c.id);
  for (const d of DIMS.filter((x) => x !== 'medium')) assert.match(css, new RegExp(`\\.stage-scrim\\[data-dim="${d}"\\]`), d);
  // Where the words sit and how large they grow: named, and the lower third styled.
  for (const v of POSITIONS) assert.ok(STRINGS.en[`prBgWords_${v}`], `prBgWords_${v} is a string`);
  for (const v of SIZES) assert.ok(STRINGS.en[`prBgSize_${v}`], `prBgSize_${v} is a string`);
  assert.match(css, /\.stage\.pos-lower \.stage-text \{/);
  assert.match(fs.readFileSync(path.join(ROOT, 'public', 'js', 'present', 'stage.js'), 'utf8'), /'pos-lower'/);
  // The copyright page lists the photographs from the same manifest.
  const legal = fs.readFileSync(path.join(ROOT, 'public', 'js', 'legal.js'), 'utf8');
  assert.match(legal, /import \{ PHOTOS \} from '\.\/backgrounds\.js'/);
  assert.match(legal, /PHOTOS\.map\(/);
});

test('cleanStyle keeps known values only; parseStyle refuses anything else', () => {
  assert.deepEqual(cleanStyle(null), DEFAULT_STYLE);
  assert.deepEqual(cleanStyle({ bg: 'candle', dim: 'strong' }), { bg: 'candle', dim: 'strong' });
  assert.deepEqual(cleanStyle({ bg: 'candle' }), { bg: 'candle', dim: 'medium' });
  assert.deepEqual(cleanStyle({ bg: 'javascript:alert(1)', dim: 'x' }), DEFAULT_STYLE);
  assert.deepEqual(cleanStyle({ bg: '__proto__' }), DEFAULT_STYLE);
  assert.deepEqual(cleanStyle({ bg: 'toString' }), DEFAULT_STYLE);
  assert.deepEqual(cleanStyle('midnight'), DEFAULT_STYLE);
  assert.equal(background('constructor'), null);
  assert.equal(background(undefined), null);
  assert.equal(background('candle').type, 'photo');
  assert.equal(background('wine').type, 'color');

  assert.deepEqual(parseStyle({ bg: 'annapurna', dim: 'light' }), { bg: 'annapurna', dim: 'light' });
  assert.deepEqual(parseStyle({ bg: 'royal' }), { bg: 'royal', dim: 'medium' });
  for (const bad of [null, undefined, 'royal', 7, [], ['royal'], {}, { bg: 'nope' }, { bg: 'royal', dim: 'very' }, { bg: 'royal', dim: null },
    { bg: 'royal', extra: 1 }, { bg: 'royal', __proto__: { dim: 'light' }, src: '/x' }, { bg: '../../etc/passwd' }, { bg: 'Candle' }]) {
    assert.equal(parseStyle(bad), null, JSON.stringify(bad));
  }
  assert.ok(isDefaultStyle(DEFAULT_STYLE));
  assert.ok(!isDefaultStyle({ bg: 'candle', dim: 'medium' }));

  // Where the words sit and how large they grow: left out at their defaults, so older styles read the same.
  assert.deepEqual(cleanStyle({ bg: 'chroma', pos: 'lower', size: 'large' }), { bg: 'chroma', dim: 'medium', pos: 'lower', size: 'large' });
  assert.deepEqual(cleanStyle({ bg: 'wine', pos: 'middle', size: 'normal' }), { bg: 'wine', dim: 'medium' });
  assert.deepEqual(cleanStyle({ bg: 'wine', pos: 'top', size: 9 }), { bg: 'wine', dim: 'medium' });
  assert.deepEqual(parseStyle({ bg: 'royal', pos: 'lower' }), { bg: 'royal', dim: 'medium', pos: 'lower' });
  assert.deepEqual(parseStyle({ bg: 'candle', dim: 'strong', size: 'small' }), { bg: 'candle', dim: 'strong', size: 'small' });
  assert.deepEqual(parseStyle({ bg: 'royal', pos: 'middle', size: 'normal' }), { bg: 'royal', dim: 'medium' });
  for (const bad of [{ bg: 'royal', pos: 'top' }, { bg: 'royal', pos: null }, { bg: 'royal', size: 2 }, { bg: 'royal', size: 'huge' }, { bg: 'royal', pos: ['lower'] }]) {
    assert.equal(parseStyle(bad), null, JSON.stringify(bad));
  }
  assert.ok(!isDefaultStyle({ bg: 'black', dim: 'medium', pos: 'lower' }));
  assert.ok(!isDefaultStyle({ bg: 'black', dim: 'medium', size: 'large' }));
  assert.equal(background('chroma').type, 'color');
});

let srv;
before(async () => { srv = await startTestServer(); });
after(async () => { await srv?.close(); });
const db = () => srv.app.store;
async function addMember(orgId, username, role) {
  const u = await db().get('SELECT id FROM users WHERE username = ?', [username]);
  await db().run('INSERT INTO org_members (org_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)', [orgId, u.id, role, Date.now()]);
}

test('background photographs are served as JPEG', async () => {
  const r = await fetch(`${srv.base}${PHOTOS[0].src}`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('content-type'), 'image/jpeg');
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  const rule = vercel.headers.find((x) => x.source === '/img/backgrounds/(.*)');
  assert.ok(rule, 'cached by the CDN for a day');
  // The local server says the same as vercel.json; the app's own files stay no-cache.
  assert.equal(r.headers.get('cache-control'), rule.headers.find((x) => x.key === 'Cache-Control').value);
  assert.equal((await fetch(`${srv.base}/js/backgrounds.js`)).headers.get('cache-control'), 'no-cache');
});

test('a setlist keeps its background: leaders set it, operators present with it, nobody stores anything unknown', async () => {
  const admin = await signup(srv.base, 'bg-admin');
  const org = (await admin.post('/api/orgs', { name: 'Background Chapel' })).json.id;
  const s = (await admin.post(`/api/orgs/${org}/setlists`, { name: 'Sunday', service_date: '2026-12-13' })).json;
  assert.equal(s.style, null, 'plain black until someone picks one');
  await admin.putJson(`/api/orgs/${org}/setlists/${s.id}/items`, { items: [{ kind: 'text', text: 'Welcome' }, { kind: 'blank' }] });
  const url = `/api/orgs/${org}/setlists/${s.id}`;

  const set = await admin.patch(url, { style: { bg: 'cross-dusk', dim: 'strong' } });
  assert.equal(set.status, 200, set.text);
  assert.deepEqual(set.json.style, { bg: 'cross-dusk', dim: 'strong' });
  assert.equal(set.json.name, 'Sunday', 'the name stays');
  assert.equal(set.json.service_date, '2026-12-13', 'the date stays');
  assert.deepEqual((await admin.get(url)).json.style, { bg: 'cross-dusk', dim: 'strong' });
  const row = await db().get('SELECT slide_style FROM setlists WHERE id = ?', [s.id]);
  assert.deepEqual(JSON.parse(row.slide_style), { bg: 'cross-dusk', dim: 'strong' });
  const audit = await db().get("SELECT details FROM audit_log WHERE org_id = ? AND action = 'setlist.update' ORDER BY id DESC LIMIT 1", [org]);
  assert.deepEqual(JSON.parse(audit.details), { before: { slide_style: null }, after: { slide_style: '{"bg":"cross-dusk","dim":"strong"}' } });

  // The deck the Present dialog loads carries it.
  const deck = await admin.get(`${url}/slides`);
  assert.equal(deck.status, 200, deck.text);
  assert.deepEqual(deck.json.style, { bg: 'cross-dusk', dim: 'strong' });

  // The lower third over a green screen, larger words: stored and handed to the slides.
  const stream = { bg: 'chroma', dim: 'medium', pos: 'lower', size: 'large' };
  assert.deepEqual((await admin.patch(url, { style: stream })).json.style, stream);
  assert.deepEqual((await admin.get(`${url}/slides`)).json.style, stream);
  // A colour; dim defaults.
  assert.deepEqual((await admin.patch(url, { style: { bg: 'wine' } })).json.style, { bg: 'wine', dim: 'medium' });

  // Anything unknown is refused and changes nothing.
  for (const style of ['wine', { bg: 'nope' }, { bg: 'wine', dim: 'max' }, { bg: 'wine', url: 'https://evil.example/x.jpg' }, [], 5, { bg: '/img/backgrounds/candle.jpg' }, { bg: 'wine', pos: 'top' }, { bg: 'wine', size: 'giant' }]) {
    const r = await admin.patch(url, { style });
    assert.equal(r.status, 400, `${JSON.stringify(style)}: ${r.text}`);
  }
  assert.deepEqual((await admin.get(url)).json.style, { bg: 'wine', dim: 'medium' });
  // A stored value that isn't a known background (an old or hand-edited row) reads as plain black.
  await db().run('UPDATE setlists SET slide_style = ? WHERE id = ?', ['{"bg":"gone"}', s.id]);
  assert.equal((await admin.get(url)).json.style, null);
  await db().run('UPDATE setlists SET slide_style = ? WHERE id = ?', ['not json', s.id]);
  assert.equal((await admin.get(url)).json.style, null);
  // null goes back to plain black.
  await admin.patch(url, { style: { bg: 'candle' } });
  const cleared = await admin.patch(url, { style: null });
  assert.equal(cleared.status, 200, cleared.text);
  assert.equal(cleared.json.style, null);
  assert.equal((await db().get('SELECT slide_style FROM setlists WHERE id = ?', [s.id])).slide_style, null);

  // Roles: an operator presents (and sees the background) but cannot change it; a leader can.
  const op = await signup(srv.base, 'bg-operator');
  const leader = await signup(srv.base, 'bg-leader');
  const viewer = await signup(srv.base, 'bg-member');
  await addMember(org, 'bg-operator', 'operator');
  await addMember(org, 'bg-leader', 'leader');
  await addMember(org, 'bg-member', 'member');
  assert.equal((await leader.patch(url, { style: { bg: 'annapurna', dim: 'light' } })).status, 200);
  assert.equal((await op.patch(url, { style: { bg: 'candle' } })).status, 403);
  assert.equal((await viewer.patch(url, { style: { bg: 'candle' } })).status, 403);
  assert.deepEqual((await op.get(`${url}/slides`)).json.style, { bg: 'annapurna', dim: 'light' });
  assert.equal((await viewer.get(`${url}/slides`)).status, 403, 'members do not present');

  // Another church can neither read nor set it.
  const other = await signup(srv.base, 'bg-other');
  const otherOrg = (await other.post('/api/orgs', { name: 'Elsewhere' })).json.id;
  assert.equal((await other.patch(url, { style: { bg: 'candle' } })).status, 404);
  assert.equal((await other.patch(`/api/orgs/${otherOrg}/setlists/${s.id}`, { style: { bg: 'candle' } })).status, 404);
  assert.deepEqual((await admin.get(url)).json.style, { bg: 'annapurna', dim: 'light' });
});
