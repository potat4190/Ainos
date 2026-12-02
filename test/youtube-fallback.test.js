// Videos YouTube refuses to play here (public/js/youtube.js): remembered in
// the browser, listed last, and skipped when the player picks the song's next
// video to play instead.
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { REFUSED_CODES, isRefused, noteRefused, forgetRefused, playableFirst, nextVideo } from '../public/js/youtube.js';

// A browser's localStorage, enough for these tests.
const memory = new Map();
globalThis.localStorage = {
  getItem: (k) => (memory.has(k) ? memory.get(k) : null),
  setItem: (k, v) => memory.set(k, String(v)),
  removeItem: (k) => memory.delete(k),
};
beforeEach(() => memory.clear());

const DAY = 24 * 3600 * 1000;
const video = (id, videoId) => ({ id, source: 'youtube', youtube: { videoId, title: videoId } });
const native = { id: 'n1', source: 'ainos', track: { id: 't1' } };

test('only errors about the video itself count as refused', () => {
  for (const code of [100, 101, 150]) assert.ok(REFUSED_CODES.has(code), String(code));
  // Bad parameters, the HTML5 player and a missing referrer are about this page, not the video.
  for (const code of [2, 5, 153, null]) assert.ok(!REFUSED_CODES.has(code), String(code));
});

test('a refused video is remembered for 30 days, and forgotten once it plays', () => {
  const t0 = Date.UTC(2026, 11, 1);
  assert.equal(isRefused('aaa', t0), false);
  noteRefused('aaa', t0);
  assert.equal(isRefused('aaa', t0 + DAY), true);
  assert.equal(isRefused('aaa', t0 + 29 * DAY), true);
  assert.equal(isRefused('aaa', t0 + 30 * DAY), false, 'owners change their settings: it gets another try');
  assert.equal(isRefused('bbb', t0 + DAY), false);

  noteRefused('aaa');
  forgetRefused('aaa');
  assert.equal(isRefused('aaa'), false);
  forgetRefused('never-refused'); // nothing to do, no error
});

test('at most 200 refused videos are kept, the newest', () => {
  const t0 = Date.now() - 1000;
  for (let i = 0; i < 205; i++) noteRefused(`v${i}`, t0 + i);
  assert.equal(Object.keys(JSON.parse(memory.get('ainos.yt.refused'))).length, 200);
  assert.equal(isRefused('v0'), false);
  assert.equal(isRefused('v4'), false);
  assert.equal(isRefused('v5'), true);
  assert.equal(isRefused('v204'), true);
});

test('storage that is broken, blocked or missing means nothing is refused', () => {
  memory.set('ainos.yt.refused', '{not json');
  assert.equal(isRefused('aaa'), false);
  memory.set('ainos.yt.refused', 'null');
  assert.equal(isRefused('aaa'), false);
  memory.set('ainos.yt.refused', JSON.stringify({ aaa: 'yesterday', bbb: Date.now() + DAY }));
  assert.equal(isRefused('aaa'), false, 'not a time');
  assert.equal(isRefused('bbb'), false, 'a time in the future');
  noteRefused('ccc'); // writes over what it can't read
  assert.equal(isRefused('ccc'), true);

  const saved = globalThis.localStorage;
  globalThis.localStorage = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  try {
    assert.equal(isRefused('ccc'), false);
    noteRefused('ddd'); // no error
    assert.deepEqual(playableFirst([video('s1', 'aaa')]).map((s) => s.id), ['s1']);
  } finally { globalThis.localStorage = saved; }
});

test('refused videos are listed last; the rest keep the server’s order', () => {
  const sources = [native, video('s1', 'aaa'), video('s2', 'bbb'), video('s3', 'ccc')];
  assert.deepEqual(playableFirst(sources).map((s) => s.id), ['n1', 's1', 's2', 's3']);
  noteRefused('aaa');
  noteRefused('ccc');
  assert.deepEqual(playableFirst(sources).map((s) => s.id), ['n1', 's2', 's1', 's3']);
  assert.deepEqual(sources.map((s) => s.id), ['n1', 's1', 's2', 's3'], 'the list itself is left alone');
});

test('the next video to try skips Ainos’s own recordings, the ones tried, and the ones refused here', () => {
  const sources = [native, video('s1', 'aaa'), video('s2', 'bbb'), video('s3', 'ccc'), { id: 's4', source: 'youtube' }];
  assert.equal(nextVideo(sources, new Set(['aaa']))?.id, 's2');
  noteRefused('bbb');
  assert.equal(nextVideo(sources, new Set(['aaa']))?.id, 's3');
  assert.equal(nextVideo(sources, new Set(['aaa', 'ccc'])), null, 'nothing left: the first video’s own problem stays shown');
  assert.equal(nextVideo([native], new Set()), null);
  assert.equal(nextVideo([], new Set()), null);
});
