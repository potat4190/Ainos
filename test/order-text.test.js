// The order of service as text and print rows (public/js/order-text.js): titles and writers,
// the chosen arrangement, scripture and text items, never a song's words.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orderRows, orderText } from '../public/js/order-text.js';
import { STRINGS } from '../public/js/i18n.js';

const setlist = {
  name: 'Sunday worship',
  items: [
    { kind: 'text', title: 'Welcome to worship', text: 'Welcome to worship\nPlease silence your phones' },
    { kind: 'song', title: 'Blessed Assurance', artist: 'Fanny Crosby', arrangement_id: 'a2', arrangements: [{ id: 'a1', name: 'Default' }, { id: 'a2', name: 'Short' }] },
    { kind: 'blank', title: '' },
    { kind: 'scripture', title: 'Psalm 23:1', usfm_ref: 'PSA.23.1' },
    { kind: 'song', title: '', artist: '', missing: true },
    { kind: 'song', title: 'येशू मेरो', artist: '' },
  ],
};

test('rows: one per item but blank slides, numbered in order, with writer and arrangement', () => {
  assert.deepEqual(orderRows(setlist), [
    { n: 1, kind: 'text', title: 'Welcome to worship', detail: '' },
    { n: 2, kind: 'song', title: 'Blessed Assurance', detail: 'Fanny Crosby · Short' },
    { n: 3, kind: 'scripture', title: 'Psalm 23:1', detail: STRINGS.en.chKindScripture },
    { n: 4, kind: 'song', title: STRINGS.en.ooMissingSong, detail: '' },
    { n: 5, kind: 'song', title: 'येशू मेरो', detail: '' },
  ]);
  assert.deepEqual(orderRows(null), []);
  assert.deepEqual(orderRows({ items: [null, { kind: 'bogus', title: 'x' }] }), []);
});

test('text: heading, church, one line an item; never the words of a text slide beyond its first line', () => {
  const text = orderText(setlist, { church: 'Night Chapel', date: 'Sunday, 13 December 2026' });
  assert.equal(text, [
    'Sunday worship · Sunday, 13 December 2026',
    'Night Chapel',
    '',
    '1. Welcome to worship',
    '2. Blessed Assurance (Fanny Crosby · Short)',
    `3. Psalm 23:1 (${STRINGS.en.chKindScripture})`,
    `4. ${STRINGS.en.ooMissingSong}`,
    '5. येशू मेरो',
    '',
  ].join('\n'));
  assert.ok(!text.includes('silence your phones'));
  assert.equal(orderText({ name: 'Empty', items: [] }), `Empty\n\n${STRINGS.en.ooEmpty}\n`);
  assert.equal(orderText({ name: 'No date', items: [{ kind: 'blank' }] }, { church: '  ' }), `No date\n\n${STRINGS.en.ooEmpty}\n`);
});
