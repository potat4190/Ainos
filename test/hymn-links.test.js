// Linking a hymnal's hymns to YouTube videos from a "number, link" list
// (server/hymn-links.js, scripts/link-hymns.js).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startTestServer, signup } from './helpers.js';
import { parseHymnLinks, linkHymns } from '../server/hymn-links.js';
import { importHymnal, hymnSongId } from '../server/hymnal-import.js';
import { thumbnailUrl } from '../server/youtube.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const vid = (n) => `hymnlink${String(n).padStart(3, '0')}`;
const video = (id, over = {}) => ({
  videoId: id, title: `Bhajan ${id}`, channelId: 'UCx', channelTitle: 'Hymn Channel', thumbnail: thumbnailUrl(id), durationMs: 200_000,
  embeddable: true, public: true, live: false, categoryId: '10', defaultLanguage: null, ...over,
});

test('a list of numbers and links is read in the forms people write it', () => {
  const { links, problems } = parseHymnLinks([
    '\uFEFFHymn number, Link',
    '# from the printed book',
    `1, https://youtu.be/${vid(1)}`,
    `#2\thttps://www.youtube.com/watch?v=${vid(2)}&t=3s`,
    `३ ; ${vid(3)}`,
    `4   https://m.youtube.com/watch?v=${vid(4)}`,
    '',
    `"5","https://youtu.be/${vid(5)}","a note"`,
    `6, येशू मेरो, https://youtu.be/${vid(6)}`,
    `1, https://youtu.be/${vid(7)}`,
    `1, ${vid(1)}`,
  ].join('\r\n'));
  assert.deepEqual(problems, []);
  assert.deepEqual(links.map((l) => [l.number, l.videoId]), [[1, vid(1)], [2, vid(2)], [3, vid(3)], [4, vid(4)], [5, vid(5)], [6, vid(6)], [1, vid(7)]]);
  assert.equal(links[0].line, 3, 'lines are counted as in the file');
});

test('what a list gets wrong is named by its line, and nothing is guessed', () => {
  const bad = parseHymnLinks(`1, https://example.com/watch?v=${vid(1)}\n2\nno number here ${vid(2)}\n0, ${vid(3)}\n4, ${vid(4)}\n5, ${vid(4)}\n6, not-a-link`);
  assert.deepEqual(bad.links.map((l) => l.number), [4]);
  assert.deepEqual(bad.problems.map((p) => Number(/^Line (\d+)/.exec(p)[1])), [1, 2, 3, 4, 6, 7]);
  assert.match(bad.problems[4], /already hymn 4/);
  assert.equal(parseHymnLinks('\n'.repeat(6000)).problems.length, 1);
  assert.deepEqual(parseHymnLinks(null), { links: [], problems: [] });
});

let srv, store, user;
before(async () => {
  srv = await startTestServer();
  store = srv.app.store;
  user = await signup(srv.base, 'hymn-links');
  const file = JSON.parse(fs.readFileSync(path.join(ROOT, 'test', 'fixtures', 'hymnal-sample.json'), 'utf8'));
  await importHymnal(store, file, { now: 1 });
});
after(() => srv?.close());

const youtube = (videos, over = {}) => ({ async videoDetails(ids) { return { ok: true, videos: videos.filter((v) => ids.includes(v.videoId)), ...over }; } });
const sources = (number) => store.all('SELECT youtube_video_id AS id, available FROM song_sources WHERE song_id = ? ORDER BY youtube_video_id', [hymnSongId('sample-hymnal', number)]);

test('videos are linked to their hymns, checked first, and the hymn page can play them', async () => {
  const links = parseHymnLinks(`1, ${vid(1)}\n2, ${vid(2)}\n2, ${vid(3)}\n5, ${vid(4)}\n900, ${vid(5)}\n5, ${vid(6)}`).links;
  const yt = youtube([video(vid(1)), video(vid(2)), video(vid(3), { embeddable: false }), video(vid(5)), video(vid(6), { live: true })]);
  const check = await linkHymns({ store, youtube: yt }, 'sample-hymnal', links, { check: true });
  assert.deepEqual(check.results.map((r) => r.status), ['ok', 'ok', 'skipped', 'skipped', 'skipped', 'skipped']);
  assert.deepEqual(await sources(1), [], '--check writes nothing');

  const { hymnal, results } = await linkHymns({ store, youtube: yt, now: 5 }, 'sample-hymnal', links);
  assert.equal(hymnal.id, 'sample-hymnal');
  assert.deepEqual(results.map((r) => [r.number, r.status]), [[1, 'added'], [2, 'added'], [2, 'skipped'], [5, 'skipped'], [900, 'skipped'], [5, 'skipped']]);
  assert.match(results[2].note, /outside YouTube/);
  assert.match(results[3].note, /not on YouTube/);
  assert.match(results[4].note, /no hymn 900/);
  assert.match(results[5].note, /live/);
  assert.deepEqual((await sources(1)).map((s) => s.id), [vid(1)]);
  const songs = await store.get("SELECT COUNT(*) AS n FROM search_index WHERE kind = 'song' AND title LIKE 'Bhajan hymnlink%'");
  assert.equal(Number(songs.n), 0, 'no songs are made from video titles');

  const page = (await user.get('/api/hymnals/sample-hymnal/hymns/1')).json;
  assert.deepEqual(page.sources.map((s) => s.youtube?.videoId), [vid(1)]);

  // Running the list again changes nothing.
  const again = await linkHymns({ store, youtube: yt }, 'sample-hymnal', links);
  assert.deepEqual(again.results.map((r) => r.status), ['exists', 'exists', 'skipped', 'skipped', 'skipped', 'skipped']);
});

test('a video another song has is moved only when asked; a hidden one comes back', async () => {
  const links = parseHymnLinks(`5, ${vid(1)}`).links;
  const yt = youtube([video(vid(1)), video(vid(2))]);
  const kept = await linkHymns({ store, youtube: yt }, 'sample-hymnal', links);
  assert.equal(kept.results[0].status, 'skipped');
  assert.match(kept.results[0].note, /another song/);
  assert.deepEqual((await sources(1)).map((s) => s.id), [vid(1)]);
  assert.equal((await linkHymns({ store, youtube: yt }, 'sample-hymnal', links, { move: true })).results[0].status, 'moved');
  assert.deepEqual((await sources(1)).map((s) => s.id), []);
  assert.deepEqual((await sources(5)).map((s) => s.id), [vid(1)]);
  await store.run('UPDATE song_sources SET available = 0 WHERE youtube_video_id = ?', [vid(2)]);
  assert.equal((await linkHymns({ store, youtube: yt }, 'sample-hymnal', parseHymnLinks(`2, ${vid(2)}`).links)).results[0].status, 'restored');
});

test('a church’s own hymnal, an unknown one, and YouTube not answering are refused', async () => {
  const links = parseHymnLinks(`1, ${vid(8)}`).links;
  await store.run("INSERT INTO orgs (id, name, default_language, created_by, created_at) VALUES ('links-org', 'Links Church', 'en', 1, 0)");
  await store.run("INSERT INTO hymnals (id, name, language, org_id, permission_note, created_at) VALUES ('links-own', 'Own', 'en', 'links-org', 'x', 0)");
  const yt = youtube([video(vid(8))]);
  await assert.rejects(linkHymns({ store, youtube: yt }, 'links-own', links), /one church/);
  await assert.rejects(linkHymns({ store, youtube: yt }, 'nope', links), /No hymnal/);
  await assert.rejects(linkHymns({ store, youtube: { async videoDetails() { return { ok: false, reason: 'no_key', videos: [] }; } } }, 'sample-hymnal', links), /YOUTUBE_API_KEY/);
  await assert.rejects(linkHymns({ store, youtube: { async videoDetails() { return { ok: false, reason: 'quota', videos: [] }; } } }, 'sample-hymnal', links), /quota/);
});

test('the script says what is wrong with a list before it opens a database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ainos-links-'));
  try {
    const list = path.join(dir, 'links.txt');
    fs.writeFileSync(list, '1, nothing\n');
    const env = { ...process.env, AINOS_DATA: dir, DATABASE_URL: '', YOUTUBE_API_KEY: '' };
    const run = (...args) => {
      try { return execFileSync(process.execPath, [path.join(ROOT, 'scripts', 'link-hymns.js'), ...args], { env, encoding: 'utf8', stdio: 'pipe' }); } catch (err) { return `${err.status} ${err.stderr}`; }
    };
    assert.match(run('sample-hymnal', list), /^1 [\s\S]*Line 1/);
    assert.match(run('sample-hymnal'), /^2 [\s\S]*Usage/);
    assert.match(run('sample-hymnal', list, '--force'), /Unknown option --force/);
    fs.writeFileSync(list, `1, ${vid(1)}\n`);
    assert.match(run('sample-hymnal', list), /No database at/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('numbers with a dot or a bracket, titles before the link, and headers with digits', () => {
  const read = (text) => parseHymnLinks(text);
  const { links, problems } = read([
    'Hymnal 2024, number and link', // a header: no hymn number in front, no link
    `1. Wonderfully ${vid(1)}`, // an 11-letter title word is not the video
    `2) https://youtu.be/${vid(2)}`,
    `3: Wonderfully https://youtu.be/${vid(3)}`,
    `4 - ${vid(4)}`,
    `५. ${vid(5)}`,
  ].join('\n'));
  assert.deepEqual(problems, []);
  assert.deepEqual(links.map((l) => [l.number, l.videoId]), [1, 2, 3, 4, 5].map((n) => [n, vid(n)]));
  assert.equal(read(`1, Wonderfully https://example.com/x`).problems.length, 1, 'a link it can’t read is not passed over for a word');
  assert.equal(read(`Hymnal 2024, https://youtu.be/${vid(1)}`).problems.length, 1, 'a line with a link is not a header');
});

test('a Postgres database is written to only with --yes, and is named without its password', async () => {
  const { databaseName, openStore } = await import('../scripts/open-store.js');
  const url = 'postgres://ainos_app.projectref:s3cret@db.example.com:6543/postgres';
  assert.equal(databaseName(url), 'ainos_app.projectref@db.example.com:6543/postgres');
  const held = process.env.DATABASE_URL;
  process.env.DATABASE_URL = url;
  try {
    await assert.rejects(openStore({ write: true }), (err) => /--yes/.test(err.message) && /projectref@db\.example\.com/.test(err.message) && !/s3cret/.test(err.message));
  } finally {
    if (held === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = held;
  }
});
