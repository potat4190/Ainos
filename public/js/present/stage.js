// Slide rendering shared by this-screen mode, the presenter view and the audience window.
// White, centred, the font size binary-searched so the text fits about 90% of the
// container. Re-fits whenever the container resizes. Sizes go through CSS custom
// properties (CSSOM), never style= attributes, so it runs under the strict CSP.
// The background is pure black unless the style picks a colour or a photograph
// (public/js/backgrounds.js); blank and end slides are always black.
import { h, clear } from '../ui.js';
import { background, cleanStyle } from '../backgrounds.js';
import { countdownText } from './countdown.js';

// Largest font size per kind, as a fraction of the stage height, so short lines aren't huge.
const CAP = { title: 0.13, song: 0.095, scripture: 0.075, text: 0.1, countdown: 0.3 };
// The style's text size: how far the cap above grows or shrinks.
const SIZE = { small: 0.8, normal: 1, large: 1.25 };

const ro = typeof ResizeObserver !== 'undefined'
  ? new ResizeObserver((entries) => { for (const e of entries) fit(e.target); })
  : null;
const observed = new WeakSet();

/** One element per line; with `roman` (Nepali in both scripts) each line's Roman form sits beneath it. */
const lineEls = (lines, roman = null) => (Array.isArray(lines) ? lines : []).map((l, i) => {
  const text = String(l ?? '');
  const r = Array.isArray(roman) && roman[i] != null ? String(roman[i]) : '';
  return r && r !== text
    ? h('div', { class: 'stage-line stage-pair' }, h('span', { lang: 'ne' }, text), h('span', { class: 'stage-roman', lang: 'ne-Latn' }, r))
    : h('div', { class: 'stage-line' }, text);
});

// Kinds of slide drawn over the chosen background; the others stay black.
const ON_BACKGROUND = new Set(['title', 'song', 'scripture', 'text', 'countdown']);

// Countdowns tick on one timer. Only the time's text changes (tabular figures, and the time
// only gets shorter), so the fit made when it was drawn still holds.
const ticking = new Set();
let tickTimer = 0;
function tick() {
  for (const c of ticking) {
    const el = c.isConnected ? c.querySelector(':scope > .stage-text .stage-cd-time') : null;
    if (!el) { ticking.delete(c); continue; }
    el.textContent = countdownText(Number(c.dataset.endsAt) - Date.now());
  }
  if (!ticking.size) { clearInterval(tickTimer); tickTimer = 0; }
}

/**
 * The background layer for a style: null for plain black, else an element filling its
 * (positioned) parent: a colour, or a photograph under a darkening scrim. thumb: the
 * small photograph, for thumbnails and pickers.
 */
export function backgroundLayer(style, { thumb = false } = {}) {
  const s = cleanStyle(style);
  const b = background(s.bg);
  if (!b || b.id === 'black') return null;
  const layer = h('div', { class: 'stage-bg', 'data-bg': b.id, 'aria-hidden': 'true' });
  layer.dataset.key = `${b.id}|${s.dim}|${thumb ? 't' : ''}`;
  if (b.type === 'photo') {
    layer.append(
      h('img', { class: 'stage-bg-img', src: thumb ? b.thumb : b.src, alt: '', decoding: 'async', draggable: 'false' }),
      h('div', { class: 'stage-scrim', 'data-dim': s.dim }));
  }
  return layer;
}

/**
 * Render one slide into container (any sized element). slide null or kind 'blank' = black.
 * slide: { kind: 'title'|'song'|'scripture'|'text'|'blank'|'end', title?, lines?, label?, attribution?, sub?, roman? },
 * or { kind: 'countdown', endsAt, label } (present/countdown.js), which ticks by itself.
 * style: { bg, dim, pos?, size? } (backgrounds.js), default plain black with the words in
 * the middle; thumb: use the small photograph. A countdown stays in the middle.
 */
export function renderSlide(container, slide, { style = null, thumb = false } = {}) {
  const kind = ['title', 'song', 'scripture', 'text', 'end', 'countdown'].includes(slide?.kind) ? slide.kind : 'blank';
  const layout = style ? cleanStyle(style) : null;
  ticking.delete(container);
  // Keep the same background element from slide to slide, so a photograph never flickers.
  const old = container.querySelector(':scope > .stage-bg');
  const fresh = style && ON_BACKGROUND.has(kind) ? backgroundLayer(style, { thumb }) : null;
  const layer = fresh && old && old.dataset.key === fresh.dataset.key ? old : fresh;
  clear(container);
  container.classList.add('stage');
  container.dataset.kind = kind;
  if (layer) container.append(layer);
  container.classList.toggle('on-photo', !!layer?.querySelector('img'));
  container.classList.toggle('on-color', !!layer && !layer.querySelector('img'));
  container.classList.toggle('pos-lower', layout?.pos === 'lower' && kind !== 'countdown');
  container.dataset.size = layout?.size || 'normal';
  let text = null;
  let foot = null;
  if (kind === 'title') {
    text = h('div', { class: 'stage-text stage-wrap' },
      h('div', { class: 'stage-line stage-title' }, slide.title || ''),
      slide.roman?.[0] ? h('div', { class: 'stage-roman stage-title-roman', lang: 'ne-Latn' }, String(slide.roman[0])) : null,
      slide.sub ? h('div', { class: 'stage-sub' }, slide.sub) : null);
    if (slide.attribution) foot = h('div', { class: 'stage-foot stage-attr' }, slide.attribution);
  } else if (kind === 'song') {
    text = h('div', { class: 'stage-text' }, lineEls(slide.lines, slide.roman));
    if (slide.label) foot = h('div', { class: 'stage-foot' }, slide.label);
  } else if (kind === 'scripture') {
    text = h('div', { class: 'stage-text stage-wrap stage-scripture' }, lineEls(slide.lines));
    if (slide.attribution) foot = h('div', { class: 'stage-foot stage-attr' }, slide.attribution);
  } else if (kind === 'text') {
    text = h('div', { class: 'stage-text stage-wrap' }, lineEls(slide.lines));
  } else if (kind === 'countdown') {
    const endsAt = Number(slide.endsAt) || 0;
    container.dataset.endsAt = String(endsAt);
    text = h('div', { class: 'stage-text stage-countdown' },
      slide.label ? h('div', { class: 'stage-cd-label' }, String(slide.label)) : null,
      h('div', { class: 'stage-line stage-cd-time' }, countdownText(endsAt - Date.now())));
    ticking.add(container);
    if (!tickTimer) tickTimer = setInterval(tick, 250);
  } else if (kind === 'end') {
    container.append(h('div', { class: 'stage-end' }, slide.title || ''));
  }
  if (text) container.append(text);
  if (foot) container.append(foot);
  container.classList.toggle('has-foot', !!foot);
  if (ro && !observed.has(container)) { ro.observe(container); observed.add(container); }
  fit(container);
}

/** Fit the text of a rendered stage to its current size. */
export function fit(container) {
  const W = container.clientWidth;
  const H = container.clientHeight;
  if (!W || !H) return;
  container.style.setProperty('--stage-small', `${Math.max(5, H * 0.034).toFixed(2)}px`);
  const box = container.querySelector(':scope > .stage-text');
  if (!box) return;
  const foot = container.querySelector(':scope > .stage-foot');
  const maxW = W * 0.9;
  const lower = container.classList.contains('pos-lower');
  const maxH = H * (lower ? (foot ? 0.27 : 0.3) : foot ? 0.8 : 0.9);
  box.style.setProperty('--stage-w', `${maxW.toFixed(2)}px`);
  let lo = 1;
  let hi = Math.max(2, H * (CAP[container.dataset.kind] || 0.1) * (SIZE[container.dataset.size] || 1));
  const fits = (px) => {
    box.style.setProperty('--slide-size', `${px.toFixed(2)}px`);
    return box.scrollWidth <= maxW + 0.5 && box.scrollHeight <= maxH + 0.5;
  };
  if (fits(hi)) return;
  for (let i = 0; i < 16; i++) {
    const mid = (lo + hi) / 2;
    if (fits(mid)) lo = mid; else hi = mid;
  }
  box.style.setProperty('--slide-size', `${lo.toFixed(2)}px`);
}
