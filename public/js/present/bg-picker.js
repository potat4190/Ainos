// The background picker: colours and photographs as small 16:9 swatches, and how much a
// photograph is darkened behind the words. Used by the Present dialog, the presenter view
// (changing it live) and a setlist's page (saving it with the setlist).
import { h } from '../ui.js';
import { t } from '../i18n.js';
import { COLORS, PHOTOS, DIMS, background, cleanStyle } from '../backgrounds.js';
import { backgroundLayer } from './stage.js';

/** A background's name, for the interface. */
export const bgName = (id) => { const b = background(id); return b ? t(b.nameKey) : ''; };

/** A small 16:9 preview of a style: "Aa" over the background. */
export function bgPreview(style) {
  return h('span', { class: 'bg-swatch-screen' },
    backgroundLayer(style, { thumb: true }),
    h('span', { class: 'bg-swatch-aa', 'aria-hidden': 'true' }, 'Aa'));
}

const LOCAL_KEY = 'ainos.slideStyle';

/** The style this device used last (for songs presented on their own), or null. */
export function rememberedStyle() {
  try { const v = JSON.parse(localStorage.getItem(LOCAL_KEY) || 'null'); return v ? cleanStyle(v) : null; } catch { return null; }
}
export function rememberStyle(style) {
  try { localStorage.setItem(LOCAL_KEY, JSON.stringify(cleanStyle(style))); } catch { /* private mode */ }
}

/**
 * The picker: { el, value() }. onChange(style) runs on every change.
 */
export function bgPicker(initial, onChange = () => {}) {
  let value = cleanStyle(initial);
  const swatches = [];
  const dimButtons = [];

  const swatch = (b) => {
    const el = h('button', {
      type: 'button', class: 'bg-swatch', 'aria-pressed': 'false', title: t(b.nameKey),
      onclick: () => set({ bg: b.id, dim: value.dim }),
    }, bgPreview({ bg: b.id, dim: value.dim }), h('span', { class: 'bg-swatch-name' }, t(b.nameKey)));
    swatches.push({ el, b });
    return el;
  };
  const group = (title, list) => h('div', { class: 'bg-group' },
    h('h4', { class: 'pr-group-title' }, title),
    h('div', { class: 'bg-swatches', role: 'group', 'aria-label': title }, list.map(swatch)));

  const dim = h('div', { class: 'bg-dim' },
    h('span', { id: `bg-dim-${Math.random().toString(36).slice(2, 8)}` }, t('prBgDim')),
    h('span', { class: 'bg-seg', role: 'group' }, DIMS.map((d) => {
      const b = h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => set({ bg: value.bg, dim: d }) }, t(`prBgDim_${d}`));
      dimButtons.push({ b, d });
      return b;
    })));
  dim.querySelector('.bg-seg').setAttribute('aria-labelledby', dim.firstChild.id);

  const sync = () => {
    for (const { el, b } of swatches) {
      const sel = b.id === value.bg;
      el.classList.toggle('selected', sel);
      el.setAttribute('aria-pressed', String(sel));
      const scrim = el.querySelector('.stage-scrim');
      if (scrim) scrim.dataset.dim = value.dim;
    }
    for (const { b, d } of dimButtons) b.setAttribute('aria-pressed', String(d === value.dim));
    dim.hidden = background(value.bg)?.type !== 'photo';
  };
  function set(next) {
    const v = cleanStyle(next);
    if (v.bg === value.bg && v.dim === value.dim) return;
    value = v;
    sync();
    onChange({ ...value });
  }

  const el = h('div', { class: 'bg-picker' },
    group(t('prBgColours'), COLORS),
    group(t('prBgPhotos'), PHOTOS),
    dim,
    h('p', { class: 'dim small' }, t('prBgNote')));
  sync();
  return { el, value: () => ({ ...value }) };
}
