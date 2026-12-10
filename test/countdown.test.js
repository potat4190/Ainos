// The countdown on the slides (public/js/present/countdown.js): the time shown, a new
// countdown, and what the slides window accepts from a message.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countdownText, newCountdown, cleanCountdown, COUNTDOWN_MINUTES, COUNTDOWN_KEY_MINUTES } from '../public/js/present/countdown.js';

test('the time left is shown as minutes and seconds, rounded up, never negative', () => {
  assert.equal(countdownText(5 * 60_000), '5:00');
  assert.equal(countdownText(5 * 60_000 - 1), '5:00', 'a part second still counts');
  assert.equal(countdownText(299_000), '4:59');
  assert.equal(countdownText(7_000), '0:07');
  assert.equal(countdownText(1), '0:01');
  assert.equal(countdownText(0), '0:00');
  assert.equal(countdownText(-4000), '0:00');
  assert.equal(countdownText(60 * 60_000), '60:00');
  assert.equal(countdownText(NaN), '0:00');
  assert.equal(countdownText(undefined), '0:00');
});

test('a new countdown ends whole minutes from now, 1 to 60, with a short label', () => {
  const now = 1_000_000;
  assert.deepEqual(newCountdown(5, 'Service begins in', now), { endsAt: now + 300_000, label: 'Service begins in' });
  assert.equal(newCountdown(0, '', now).endsAt, now + 60_000, 'at least a minute');
  assert.equal(newCountdown(500, '', now).endsAt, now + 3_600_000, 'at most an hour');
  assert.equal(newCountdown('abc', null, now).endsAt, now + 60_000);
  assert.equal(newCountdown(2, null, now).label, '');
  assert.equal(newCountdown(2, 'x'.repeat(500), now).label.length, 80);
  assert.ok(COUNTDOWN_MINUTES.includes(COUNTDOWN_KEY_MINUTES));
  assert.ok(COUNTDOWN_MINUTES.every((m) => Number.isInteger(m) && m >= 1 && m <= 60));
});

test('the slides window accepts only a plausible countdown from a message', () => {
  const now = 5_000_000;
  assert.deepEqual(cleanCountdown({ endsAt: now + 120_000, label: 'Soon' }, now), { endsAt: now + 120_000, label: 'Soon' });
  assert.deepEqual(cleanCountdown({ endsAt: now - 1000, label: 'Over' }, now), { endsAt: now - 1000, label: 'Over' }, 'just ended: shows 0:00');
  assert.equal(cleanCountdown({ endsAt: now + 2 * 3_600_000 }, now), null, 'too far ahead');
  assert.equal(cleanCountdown({ endsAt: now - 2 * 3_600_000 }, now), null, 'long gone');
  for (const bad of [null, undefined, 0, 'x', [], [now], { endsAt: 'soon' }, { endsAt: Infinity }, { endsAt: NaN }, {}]) {
    assert.equal(cleanCountdown(bad, now), null, JSON.stringify(bad));
  }
  assert.equal(cleanCountdown({ endsAt: now + 1000, label: 42 }, now).label, '', 'a label must be text');
  assert.equal(cleanCountdown({ endsAt: now + 1000, label: '<b>x</b>'.repeat(40) }, now).label.length, 80);
  assert.deepEqual(Object.keys(cleanCountdown({ endsAt: now + 1000, label: 'a', extra: 1, __proto__: { polluted: true } }, now)).sort(), ['endsAt', 'label']);
});
