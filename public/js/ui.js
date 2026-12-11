// DOM helpers. Everything user-provided goes in via text nodes, never innerHTML.
import { t, errorText } from './i18n.js';

export function h(tag, attrs = {}, ...children) {
  const el = tag === 'svg' || tag === 'use' ? document.createElementNS('http://www.w3.org/2000/svg', tag) : document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k === 'style' && typeof v === 'object') for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function icon(name, cls = 'icon') {
  const svg = h('svg', { class: cls, 'aria-hidden': 'true' });
  svg.append(h('use', { href: `#i-${name}` }));
  return svg;
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

export function fmtTime(ms) {
  if (!Number.isFinite(ms) || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function fmtDuration(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min`;
  return `${Math.floor(min / 60)} hr ${min % 60} min`;
}

export function fmtNumber(n) {
  return new Intl.NumberFormat().format(n);
}

export function fmtBytes(b) {
  if (!Number.isFinite(b)) return '–';
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / 1024 ** 2).toFixed(1)} MB`;
}

export function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return t('justNow');
  if (s < 3600) return t('minutesAgo', { n: Math.floor(s / 60) });
  if (s < 86400) return t('hoursAgo', { n: Math.floor(s / 3600) });
  const days = Math.floor(s / 86400);
  return days === 1 ? t('yesterday') : t('daysAgo', { n: days });
}

/**
 * Wrap an async event handler: while it runs, the button that fired it is
 * disabled (no double submits); if it fails, the user gets a toast instead of
 * a silent no-op. onError can undo an optimistic change.
 */
export function safely(fn, { onError } = {}) {
  return async (e) => {
    const btn = e?.currentTarget instanceof HTMLButtonElement ? e.currentTarget : null;
    if (btn?.disabled) return;
    if (btn) btn.disabled = true;
    try {
      await fn(e);
    } catch (err) {
      onError?.(err);
      toast(errorText(err), { error: true });
    } finally {
      if (btn) btn.disabled = false;
    }
  };
}

export function img(src, cls = 'art', alt = '') {
  return h('img', { src, class: cls, alt, loading: 'lazy', decoding: 'async' });
}

/** 2x2 mosaic of covers, like generated playlist artwork; an icon when there are none (an empty playlist, or one of YouTube songs only). */
export function mosaic(covers, cls = 'art') {
  const list = (covers || []).filter(Boolean);
  if (list.length >= 4) return h('div', { class: `${cls} mosaic` }, list.slice(0, 4).map((c) => h('img', { src: c, alt: '', loading: 'lazy' })));
  if (list.length) return h('div', { class: `${cls} mosaic single` }, h('img', { src: list[0], alt: '', loading: 'lazy' }));
  return h('div', { class: `${cls} mosaic single mosaic-empty` }, icon('queue'));
}

export function likedArt(cls = 'art') {
  return h('div', { class: `${cls} art-liked` }, icon('heart-fill'));
}

// ---------- toasts ----------
/** Where a toast shows: in the open dialog, if there is one (the page behind it is covered), else in the page. */
function toastRoot() {
  const dlg = [...document.querySelectorAll('dialog[open]')].at(-1);
  if (!dlg) return document.getElementById('toasts');
  let root = dlg.querySelector(':scope > .toasts');
  if (!root) dlg.append(root = h('div', { class: 'toasts', 'aria-live': 'polite' }));
  return root;
}
export function toast(message, { error = false, ms = error ? 6000 : 2800 } = {}) {
  const root = toastRoot();
  const t = h('div', { class: `toast${error ? ' error' : ''}`, role: error ? 'alert' : 'status' }, message);
  root.append(t);
  setTimeout(() => t.remove(), ms);
}

// ---------- context menus ----------
let openMenu = null;
let menuOpener = null;
export function closeMenu({ restoreFocus = false } = {}) {
  if (openMenu) {
    openMenu.remove();
    openMenu = null;
    if (restoreFocus && menuOpener?.isConnected) menuOpener.focus();
    menuOpener = null;
  }
}
document.addEventListener('pointerdown', (e) => {
  if (openMenu && !openMenu.contains(e.target)) closeMenu();
});
document.addEventListener('keydown', (e) => {
  if (!openMenu) return;
  if (e.key === 'Escape') { e.preventDefault(); closeMenu({ restoreFocus: true }); return; }
  if (e.key === 'Tab') { closeMenu({ restoreFocus: true }); return; }
  const items = [...openMenu.querySelectorAll('button:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  const go = (n) => { e.preventDefault(); items[(n + items.length) % items.length]?.focus(); };
  if (e.key === 'ArrowDown') go(i + 1);
  else if (e.key === 'ArrowUp') go(i < 0 ? items.length - 1 : i - 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(items.length - 1);
});
window.addEventListener('hashchange', closeMenu);

/** items: [{label, icon, onClick, disabled} | 'sep' | {label, submenu: [...]}] */
export function showMenu(anchorOrEvent, items) {
  closeMenu();
  const opener = anchorOrEvent?.currentTarget || anchorOrEvent?.target || anchorOrEvent;
  const menu = h('div', { class: 'menu', role: 'menu' });
  const build = (list) => {
    clear(menu);
    for (const it of list) {
      if (it === 'sep') { menu.append(h('hr')); continue; }
      const b = h('button', { role: 'menuitem', disabled: it.disabled }, it.icon ? icon(it.icon) : null, it.label, it.submenu ? h('span', { class: 'dim', style: { 'margin-left': 'auto' } }, '›') : null);
      b.addEventListener('click', (e) => {
        e.stopPropagation();
        if (it.submenu) { build(it.submenu); menu.querySelector('button')?.focus(); return; }
        closeMenu({ restoreFocus: true });
        it.onClick?.(e);
      });
      menu.append(b);
    }
  };
  build(items);
  document.getElementById('menu-root').append(menu);
  openMenu = menu;
  menuOpener = opener instanceof HTMLElement ? opener.closest('button, a, [tabindex]') || opener : null;
  let x, y;
  if (anchorOrEvent instanceof MouseEvent && anchorOrEvent.type === 'contextmenu') {
    x = anchorOrEvent.clientX; y = anchorOrEvent.clientY;
  } else {
    const el = anchorOrEvent.currentTarget || anchorOrEvent.target || anchorOrEvent;
    const r = el.getBoundingClientRect();
    x = r.left; y = r.bottom + 4;
  }
  const mr = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(8, Math.min(x, innerWidth - mr.width - 8))}px`;
  menu.style.top = `${Math.max(8, y + mr.height > innerHeight - 8 ? y - mr.height - 8 : y)}px`;
  menu.querySelector('button')?.focus();
}

// ---------- dialog ----------
export function promptDialog({ title, fields, submitLabel = t('save') }) {
  return new Promise((resolve) => {
    const form = h('form', { method: 'dialog' });
    const inputs = {};
    form.append(h('h2', {}, title));
    for (const f of fields) {
      const input = f.type === 'textarea'
        ? h('textarea', { name: f.name, maxlength: f.max || 300, placeholder: f.placeholder || '' })
        : h('input', { name: f.name, maxlength: f.max || 100, placeholder: f.placeholder || '', required: f.required });
      input.value = f.value || '';
      inputs[f.name] = input;
      form.append(h('label', { class: 'field' }, f.label, input));
    }
    const cancel = h('button', { type: 'button', class: 'btn btn-ghost btn-sm' }, t('cancel'));
    form.append(h('div', { class: 'dialog-actions' }, cancel, h('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, submitLabel)));
    const dlg = h('dialog', {}, form);
    document.body.append(dlg);
    let result = null;
    form.addEventListener('submit', () => {
      result = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]));
    });
    cancel.addEventListener('click', () => dlg.close());
    dlg.addEventListener('close', () => { dlg.remove(); resolve(result); });
    dlg.showModal();
    Object.values(inputs)[0]?.select();
  });
}

/**
 * A form in a modal dialog that stays open until it works: onSubmit(values) may
 * throw, and the error shows inside the dialog, next to what was typed.
 * Resolves to what onSubmit returned (or the values), or null if cancelled.
 * A field is { name, label, type (text, password, textarea, select), value,
 * options, max, min, required, autocomplete, placeholder, help, lang }; a
 * password is never trimmed; a checkbox gives true or false.
 */
export function formDialog({ title, intro, fields = [], submitLabel = t('save'), danger = false, wide = false, onSubmit }) {
  return new Promise((resolve) => {
    const inputs = {};
    const error = h('p', { class: 'form-error', role: 'alert' });
    const rows = fields.map((f) => {
      const common = { name: f.name, required: f.required, lang: f.lang };
      const text = { ...common, maxlength: f.max || 100, minlength: f.min, placeholder: f.placeholder, autocomplete: f.autocomplete || 'off' };
      let input;
      if (f.type === 'select') input = h('select', common, f.options.map(([v, label]) => h('option', { value: v, selected: String(v) === String(f.value ?? '') }, label)));
      else if (f.type === 'textarea') input = h('textarea', { ...text, rows: f.rows });
      else if (f.type === 'checkbox') input = h('input', { ...common, type: 'checkbox', checked: !!f.value });
      else input = h('input', { ...text, type: f.type || 'text' });
      if (f.type !== 'select' && f.type !== 'checkbox') input.value = f.value ?? '';
      inputs[f.name] = input;
      const help = f.help ? h('span', { class: 'muted small field-help', id: `fd-${f.name}-help` }, f.help) : null;
      if (help) input.setAttribute('aria-describedby', help.id);
      if (f.type === 'checkbox') return h('div', { class: 'field field-check' }, h('label', {}, input, h('span', {}, f.label)), help);
      return h('label', { class: 'field' }, f.label, input, help);
    });
    const cancel = h('button', { type: 'button', class: 'btn btn-ghost btn-sm' }, t('cancel'));
    const submit = h('button', { type: 'submit', class: `btn btn-sm ${danger ? 'btn-danger' : 'btn-primary'}` }, submitLabel);
    const form = h('form', {}, h('h2', {}, title), intro ? h('p', { class: 'muted small dialog-intro' }, intro) : null, rows, error,
      h('div', { class: 'dialog-actions' }, cancel, submit));
    const dlg = h('dialog', { class: wide ? 'dialog-wide' : null }, form);
    let result = null;
    let saving = null; // the submit under way: the dialog waits for its answer
    const save = async (values) => {
      try {
        const out = await onSubmit?.(values);
        result = out === undefined ? values : out;
        dlg.close();
      } catch (err) {
        if (dlg.open) error.textContent = errorText(err);
        else toast(errorText(err), { error: true }); // closed all the same (a second Escape)
      }
    };
    form.addEventListener('submit', async (e) => {
      e.preventDefault(); // the page's CSP has form-action 'self'; nothing is ever posted by the browser itself
      if (saving) return;
      const values = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.type === 'checkbox' ? el.checked : el.type === 'password' ? el.value : el.value.trim()]));
      error.textContent = '';
      submit.disabled = cancel.disabled = true;
      saving = save(values);
      await saving;
      saving = null;
      submit.disabled = cancel.disabled = false;
    });
    cancel.addEventListener('click', () => dlg.close());
    dlg.addEventListener('cancel', (e) => { if (saving) e.preventDefault(); }); // Escape
    dlg.addEventListener('close', async () => { dlg.remove(); await saving; resolve(result); });
    document.body.append(dlg);
    dlg.showModal();
    const first = Object.values(inputs)[0];
    if (first) { first.focus(); first.select?.(); }
  });
}

/** Horizontal slider with pointer + keyboard support. onChange(fraction, final). */
export function bindSlider(el, { onInput, onCommit, step = 0.05 }) {
  let dragging = false;
  const frac = (e) => {
    const r = el.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  el.addEventListener('pointerdown', (e) => {
    dragging = true;
    el.classList.add('dragging');
    el.setPointerCapture(e.pointerId);
    onInput?.(frac(e));
  });
  el.addEventListener('pointermove', (e) => { if (dragging) onInput?.(frac(e)); });
  const end = (e) => {
    if (!dragging) return;
    dragging = false;
    el.classList.remove('dragging');
    onCommit?.(frac(e));
  };
  el.addEventListener('pointerup', end);
  el.addEventListener('pointercancel', () => { dragging = false; el.classList.remove('dragging'); });
  el.addEventListener('keydown', (e) => {
    const cur = Number(el.getAttribute('aria-valuenow') || 0) / 100;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); onCommit?.(Math.min(1, cur + step)); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); onCommit?.(Math.max(0, cur - step)); }
    if (e.key === 'Home') { e.preventDefault(); onCommit?.(0); }
    if (e.key === 'End') { e.preventDefault(); onCommit?.(1); }
  });
  return { isDragging: () => dragging };
}

export function setSlider(el, fillEl, thumbEl, fraction, valueText) {
  const pct = `${(Math.min(1, Math.max(0, fraction)) * 100).toFixed(2)}%`;
  fillEl.style.width = pct;
  if (thumbEl) thumbEl.style.left = pct;
  const now = String(Math.round(fraction * 100));
  // Called every frame: only touch the attributes when they change.
  if (el.getAttribute('aria-valuenow') !== now) el.setAttribute('aria-valuenow', now);
  if (valueText && el.getAttribute('aria-valuetext') !== valueText) el.setAttribute('aria-valuetext', valueText);
}
