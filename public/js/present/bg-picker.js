// The background picker: colours and photographs as small 16:9 swatches, how much a
// photograph is darkened behind the words, where the words sit and how large they grow. Used by the Present dialog, the presenter view
// (changing it live) and a setlist's page (saving it with the setlist).
import { h } from '../ui.js';
import { t } from '../i18n.js';
import { COLORS, PHOTOS, DIMS, POSITIONS, SIZES, background, cleanStyle } from '../backgrounds.js';
import { backgroundLayer } from './stage.js';

/** A background's name, for the interface. */
export const bgName = (id) => { const b = background(id); return b ? t(b.nameKey) : ''; };

/** A style's name: its background, then where the words sit and their size when not the usual. */
export function styleName(style) {
  const s = cleanStyle(style);
  return [bgName(s.bg), s.pos && t(`prBgWords_${s.pos}`), s.size && t(`prBgSize_${s.size}`)].filter(Boolean).join(' · ');
}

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
  const segs = []; // { buttons, values, prop, fallback }

  const swatch = (b) => {
    const el = h('button', {
      type: 'button', class: 'bg-swatch', 'aria-pressed': 'false', title: t(b.nameKey),
      onclick: () => set({ ...value, bg: b.id }),
    }, bgPreview({ bg: b.id, dim: value.dim }), h('span', { class: 'bg-swatch-name' }, t(b.nameKey)));
    swatches.push({ el, b });
    return el;
  };
  const group = (title, list) => h('div', { class: 'bg-group' },
    h('h4', { class: 'pr-group-title' }, title),
    h('div', { class: 'bg-swatches', role: 'group', 'aria-label': title }, list.map(swatch)));

  // A row of choices for one of the style's settings; labels are t(`${labelKey}_${value}`).
  const seg = (labelKey, values, prop, fallback) => {
    const id = `bg-${prop}-${Math.random().toString(36).slice(2, 8)}`;
    const buttons = values.map((v) => h('button', { type: 'button', 'aria-pressed': 'false', onclick: () => set({ ...value, [prop]: v }) }, t(`${labelKey}_${v}`)));
    segs.push({ buttons, values, prop, fallback });
    return h('div', { class: 'bg-dim' }, h('span', { id }, t(labelKey)), h('span', { class: 'bg-seg', role: 'group', 'aria-labelledby': id }, buttons));
  };
  const dim = seg('prBgDim', DIMS, 'dim', 'medium');
  const words = seg('prBgWords', POSITIONS, 'pos', 'middle');
  const size = seg('prBgSize', SIZES, 'size', 'normal');

  const sync = () => {
    for (const { el, b } of swatches) {
      const sel = b.id === value.bg;
      el.classList.toggle('selected', sel);
      el.setAttribute('aria-pressed', String(sel));
      const scrim = el.querySelector('.stage-scrim');
      if (scrim) scrim.dataset.dim = value.dim;
    }
    for (const { buttons, values, prop, fallback } of segs) {
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(values[i] === (value[prop] ?? fallback))));
    }
    dim.hidden = background(value.bg)?.type !== 'photo';
  };
  function set(next) {
    const v = cleanStyle(next);
    if (JSON.stringify(v) === JSON.stringify(value)) return;
    value = v;
    sync();
    onChange({ ...value });
  }

  const el = h('div', { class: 'bg-picker' },
    group(t('prBgColours'), COLORS),
    group(t('prBgPhotos'), PHOTOS),
    dim, words, size,
    h('p', { class: 'dim small' }, t('prBgNote')),
    h('p', { class: 'dim small' }, t('prBgStreamNote')));
  sync();
  return { el, value: () => ({ ...value }) };
}
