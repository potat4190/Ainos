// The audience window (/present.html#<sessionId>): a black page that shows the slides the
// presenter sends over BroadcastChannel('ainos-present-' + sessionId). Navigation keys here
// are sent back to the presenter, so a clicker plugged into the projector machine still works.
// Everything received is rendered as text through h() (no HTML); a background is only
// ever one of the known ids in backgrounds.js (cleanStyle), a countdown only a time (cleanCountdown).
import { h } from '../ui.js';
import { t } from '../i18n.js';
import { renderSlide } from './stage.js';
import { cleanStyle, DEFAULT_STYLE } from '../backgrounds.js';
import { cleanCountdown } from './countdown.js';

const NAV_KEYS = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Spacebar', 'ArrowLeft', 'ArrowUp', 'PageUp', 'Home', 'End', 'p', 'P', 'k', 'K', 'MediaPlayPause', 'b', 'B', '.', 'c', 'C', '?']);
const KINDS = new Set(['title', 'song', 'scripture', 'text', 'blank', 'end']);
const MAX_SLIDES = 2001;

document.title = t('prAudienceTitle');
const root = document.getElementById('audience');
const stage = h('div', { class: 'stage pr-audience-stage' });
const promptText = h('span', {}, t('prWaiting'));
const prompt = h('div', { class: 'pr-prompt' }, promptText);
root.append(stage, prompt);
renderSlide(stage, null);

const raw = decodeURIComponent(location.hash.slice(1));
const sessionId = /^[A-Za-z0-9-]{8,64}$/.test(raw) ? raw : null;

let slides = [];
let index = 0;
let placed = false;
let connected = false;
let ended = false;
let style = DEFAULT_STYLE;
let black = false;
let countdown = null; // { endsAt, label }: shown instead of the slides

const channel = sessionId && 'BroadcastChannel' in window ? new BroadcastChannel(`ainos-present-${sessionId}`) : null;
const send = (msg) => { try { channel?.postMessage(msg); } catch { /* closed */ } };

const clean = (s) => {
  const lines = Array.isArray(s?.lines) ? s.lines.slice(0, 50).map((l) => String(l ?? '')) : [];
  const str = (v) => (v == null ? '' : String(v));
  const roman = Array.isArray(s?.roman) ? s.roman.slice(0, 50).map((l) => String(l ?? '')) : null;
  return { kind: KINDS.has(s?.kind) ? s.kind : 'blank', title: str(s?.title), label: str(s?.label), attribution: str(s?.attribution), sub: str(s?.sub), lines, roman };
};
const clampIndex = (i) => Math.max(0, Math.min(slides.length - 1, Math.floor(Number(i)) || 0));

function show() {
  renderSlide(stage, black ? null : countdown ? { kind: 'countdown', ...countdown } : slides[index] || null, { style });
}

function updatePrompt() {
  if (document.fullscreenElement || ended) { prompt.hidden = true; return; }
  prompt.hidden = false;
  promptText.textContent = !connected ? t('prWaiting') : placed ? t('prClickFullscreen') : t('prDragToProjector');
}

function endScreen() {
  ended = true;
  renderSlide(stage, { kind: 'end', title: t('prEndOfPresentation'), lines: [] });
  updatePrompt();
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  window.close(); // works when the presenter opened this window
}

if (channel) {
  channel.onmessage = (e) => {
    const m = e.data || {};
    if (m.type === 'deck' && Array.isArray(m.slides)) {
      slides = m.slides.slice(0, MAX_SLIDES).map(clean);
      index = clampIndex(m.index);
      placed = !!m.placed;
      style = cleanStyle(m.style);
      black = m.black === true;
      countdown = cleanCountdown(m.countdown);
      connected = true;
      ended = false;
      show();
      updatePrompt();
    } else if (m.type === 'go' && connected) {
      index = clampIndex(m.index);
      show();
    } else if (m.type === 'style' && connected) {
      style = cleanStyle(m.style);
      show();
    } else if (m.type === 'countdown' && connected) {
      countdown = cleanCountdown(m.countdown);
      show();
    } else if (m.type === 'black' && connected) {
      black = m.on === true;
      show();
    } else if (m.type === 'end') {
      endScreen();
    }
  };
}
send({ type: 'hello' });

// Click: first go full screen, afterwards advance (like a slideshow).
document.addEventListener('click', () => {
  if (!document.fullscreenElement) {
    document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch?.(() => {});
  } else if (connected && !ended) {
    send({ type: 'key', key: 'ArrowRight' });
  }
});
document.addEventListener('contextmenu', (e) => {
  if (!document.fullscreenElement || !connected) return;
  e.preventDefault();
  send({ type: 'key', key: 'ArrowLeft' });
});
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (NAV_KEYS.has(e.key)) {
    e.preventDefault();
    if (connected && !ended) send({ type: 'key', key: e.key });
  }
});
document.addEventListener('fullscreenchange', updatePrompt);

// Hide the cursor when it's idle.
let idleTimer;
const wake = () => {
  document.body.classList.remove('pr-idle');
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => document.body.classList.add('pr-idle'), 2000);
};
document.addEventListener('mousemove', wake);
wake();
updatePrompt();
