// The hymnbook (spec 5.8): a numbered hymnal opened like the printed book.
// Look a hymn up by number (12 or १२) or by title (in Devanagari or English
// letters), read its words in Devanagari, Roman letters or both, page to the
// next hymn, and listen to it once it has a recording (a YouTube source on its
// song; until then the Listen button says there is none yet).
//
// Routes: #/hymnbook (the one book, or a list), #/hymnbook/<id> (its index),
// #/hymnbook/<id>/<number> (one hymn).
import { h, icon, clear, safely } from './ui.js';
import { api, youtubeTrack } from './api.js';
import { t, sectionName } from './i18n.js';
import { parseHymnNumber } from './hymn-number.js';
import { romanize, hasDevanagari, SCRIPTS } from './translit.js';
import { presentButton } from './present-song.js';
import { addVideo } from './catalog-admin.js';
import { playableFirst } from './youtube.js';

const enc = encodeURIComponent;
const SCRIPT_KEY = 'ainos.hymnScript';
const SCRIPT_LABEL = { devanagari: 'scriptDevanagari', roman: 'scriptRoman', both: 'scriptBoth' };
const SCRIPT_NAME = { devanagari: 'scriptDevanagariName', roman: 'scriptRomanName', both: 'scriptBothName' };
const MAX_LISTED = 300;

export const getScript = () => { try { const s = localStorage.getItem(SCRIPT_KEY); return SCRIPTS.includes(s) ? s : 'devanagari'; } catch { return 'devanagari'; } };
const setScript = (s) => { try { localStorage.setItem(SCRIPT_KEY, s); } catch { /* storage blocked */ } };

/** Lowercase, accents and spaces folded, for matching what someone types against a title. */
const fold = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Called once when the app starts: the Hymnbook link shows only when a hymnbook is there to open. */
export async function onStart(app) {
  let list = [];
  try { list = await api.get('/api/hymnals'); } catch { /* the link just stays hidden */ }
  app.hymnals = list;
  for (const id of ['nav-hymnbook', 'mnav-hymnbook']) {
    const el = document.getElementById(id);
    if (el) el.hidden = !list.length;
  }
}

/** A row of chips: Devanagari / Roman / Both. */
export function scriptSwitch(current, onChange, { label = t('hbScript') } = {}) {
  return h('div', { class: 'chips hb-script', role: 'group', 'aria-label': label },
    SCRIPTS.map((s) => h('button', {
      type: 'button', class: `chip${s === current ? ' active' : ''}`, 'aria-pressed': String(s === current), title: t(SCRIPT_NAME[s]),
      lang: s === 'devanagari' ? 'ne' : null, onclick: () => { if (s !== current) onChange(s); },
    }, t(SCRIPT_LABEL[s]))));
}

/**
 * A hymnal's credit: its text, then its license, linked when it has a link
 * (a Creative Commons license asks for both wherever the words are shown).
 * credit: { text, license, url } from the server, or null.
 */
export function creditLine(credit, cls = 'hb-credit') {
  if (!credit?.text) return null;
  const license = !credit.license ? null : credit.url
    ? h('a', { href: credit.url, target: '_blank', rel: 'license noopener noreferrer', 'aria-label': t('hbLicenseLink', { license: credit.license }) }, credit.license)
    : credit.license;
  return h('p', { class: `${cls} dim small` }, h('span', { class: 'sr-only' }, `${t('hbCredit')}: `), credit.text, license ? [' · ', license] : null);
}

/** One line of words in the chosen script: an element per line, Roman under Devanagari for both. */
function wordLines(lines, script) {
  return lines.map((line) => {
    const deva = hasDevanagari(line);
    if (script === 'roman' || !deva) return h('div', { class: 'hb-line', lang: deva ? 'ne-Latn' : null }, deva ? romanize(line) : line);
    if (script === 'both') return h('div', { class: 'hb-line' }, h('span', { lang: 'ne' }, line), h('span', { class: 'hb-roman', lang: 'ne-Latn' }, romanize(line)));
    return h('div', { class: 'hb-line', lang: 'ne' }, line);
  });
}

/** A title in the chosen script (both = Devanagari, with Roman beneath via `sub`). */
const titleIn = (title, script) => (script === 'roman' && hasDevanagari(title) ? romanize(title) : title);

export async function hymnbook(el, params, app) {
  const [hymnalId, number] = String(params.id || '').split('/');
  if (!hymnalId) return shelf(el, app);
  if (number) return hymn(el, hymnalId, number, app);
  return index(el, hymnalId, params);
}

/** #/hymnbook: straight to the one hymnbook, or a list when there are several. */
async function shelf(el, app) {
  const list = await api.get('/api/hymnals');
  app.hymnals = list;
  if (list.length === 1) { location.replace(`#/hymnbook/${enc(list[0].id)}`); return; }
  if (!list.length) {
    el.append(h('div', { class: 'empty' }, icon('book', 'icon empty-ic'), h('h1', {}, t('hbNone')), h('p', {}, t('hbNoneSub'))));
    return;
  }
  el.append(h('h1', { class: 'hb-shelf-title' }, t('navHymnbook')),
    h('ul', { class: 'hb-shelf' }, list.map((x) => h('li', {}, h('a', { class: 'hb-book', href: `#/hymnbook/${enc(x.id)}` },
      icon('book', 'icon hb-book-ic'), h('span', { class: 'hb-book-name', lang: x.language }, x.name),
      h('span', { class: 'dim small' }, x.entries === 1 ? t('hbHymn1') : t('hbHymns', { n: x.entries })))))));
}

/** #/hymnbook/<id>: the index, with "number or title" lookup. */
async function index(el, hymnalId, params) {
  const book = await api.get(`/api/hymnals/${enc(hymnalId)}`);
  const entries = book.entries.map((e) => ({ ...e, roman: hasDevanagari(e.title) ? romanize(e.title) : '', key: fold(`${e.title} ${hasDevanagari(e.title) ? romanize(e.title) : ''}`) }));
  const find = h('input', { class: 'hb-find', type: 'search', placeholder: t('hbFind'), 'aria-label': t('hbFind'), autocomplete: 'off', spellcheck: 'false', value: params.q || '' });
  const list = h('ol', { class: 'hb-index' });
  const note = h('p', { class: 'dim small hb-note', role: 'status' });
  const open = (n) => { location.hash = `#/hymnbook/${enc(book.id)}/${n}`; };

  const matches = () => {
    const q = find.value.trim();
    const n = parseHymnNumber(q);
    if (n) return entries.filter((e) => e.number === n).concat(entries.filter((e) => e.number !== n && String(e.number).startsWith(String(n))));
    const f = fold(q);
    return f ? entries.filter((e) => e.key.includes(f)) : entries;
  };
  const render = () => {
    const shown = matches();
    clear(list);
    for (const e of shown.slice(0, MAX_LISTED)) {
      list.append(h('li', {}, h('a', { class: 'hb-entry', href: `#/hymnbook/${enc(book.id)}/${e.number}` },
        h('span', { class: 'hb-num' }, String(e.number)),
        h('span', { class: 'hb-entry-main' }, h('span', { class: 'hb-entry-title', lang: book.language }, e.title),
          e.roman ? h('span', { class: 'hb-entry-roman dim small', lang: 'ne-Latn' }, e.roman) : null))));
    }
    note.textContent = !shown.length ? t('hbNoMatch') : shown.length > MAX_LISTED ? t('hbShowing', { shown: MAX_LISTED, total: shown.length }) : '';
  };
  find.addEventListener('input', () => {
    render();
    // Keep what was typed in the address, so Back from a hymn returns to the same list.
    history.replaceState(null, '', `#/hymnbook/${enc(book.id)}${find.value.trim() ? `?q=${enc(find.value.trim())}` : ''}`);
  });
  find.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const n = parseHymnNumber(find.value);
    const hit = n ? entries.find((x) => x.number === n) : matches().length === 1 ? matches()[0] : null;
    if (hit) { e.preventDefault(); open(hit.number); }
  });

  el.append(
    h('header', { class: 'hb-head' },
      h('div', { class: 'hb-kind' }, icon('book'), t('hbKind')),
      h('h1', { class: 'hb-title', lang: book.language }, book.name),
      h('div', { class: 'dim small' }, entries.length === 1 ? t('hbHymn1') : t('hbHymns', { n: entries.length }))),
    h('div', { class: 'hb-findbar' }, find, h('p', { class: 'dim small' }, t('hbFindHelp'))),
    note, list, creditLine(book.credit));
  render();
  queueMicrotask(() => find.focus({ preventScroll: true }));
}

/** The sections to show: the hymnal's language, the book's own (global) words before a church's. */
function hymnSections(d, language) {
  const inLang = d.sections.filter((s) => s.language === language);
  const pool = inLang.length ? inLang : d.sections;
  const byLabel = new Map();
  for (const s of [...pool].sort((a, b) => Number(!!a.org_id) - Number(!!b.org_id))) if (!byLabel.has(s.label)) byLabel.set(s.label, s);
  const arr = d.arrangements.find((a) => !a.org_id) || d.arrangements.find((a) => a.name === 'Default') || d.arrangements[0];
  let order = (arr?.section_order || []).filter((l) => byLabel.has(l));
  if (!order.length) order = [...byLabel.keys()];
  return { byLabel, order };
}

/** #/hymnbook/<id>/<number>: one hymn. */
async function hymn(el, hymnalId, number, app) {
  const d = await api.get(`/api/hymnals/${enc(hymnalId)}/hymns/${enc(number)}`);
  let script = getScript();
  const base = `#/hymnbook/${enc(d.hymnal.id)}`;
  const { byLabel, order } = hymnSections(d, d.hymnal.language);

  // Listen: the hymn's YouTube recording when it has one (the owner adds the links).
  const video = playableFirst(d.sources || []).find((s) => s.source === 'youtube' && s.youtube); // one YouTube refused here lately only if it has no other
  const hymnSong = { id: d.song.id, name: d.song.title, artist: { name: d.song.artist || d.hymnal.name }, language: d.song.language, sources: [video] };
  const item = video ? youtubeTrack(hymnSong, video) : null;
  const listen = video
    ? h('button', { type: 'button', class: 'btn btn-primary hb-listen', onclick: () => app.playYouTube(hymnSong, video) }, icon('play'), t('hbListen'))
    : h('button', { type: 'button', class: 'btn btn-ghost hb-listen', disabled: true, 'aria-describedby': 'hb-listen-note' }, icon('play'), t('hbListen'));
  // A catalog admin gives a hymn its recording from its own page (not a church's own hymn: its songs aren't the catalog's).
  const addListen = !app.me?.is_admin || video || d.org_song ? null : h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: safely(async () => { if (await addVideo(d.song)) app.route(); }) }, icon('plus'), t('caAddVideo'));
  const listenNote = video ? null : h('span', { class: 'dim small', id: 'hb-listen-note' }, t('hbListenSoon'));

  // For people who run slides in a church: this hymn, in the script shown here.
  const presentHost = h('span', { class: 'hb-present' });
  if (order.length) presentButton({ songId: d.song.id, orgIds: d.sections.some((s) => !s.org_id) ? null : d.sections.map((s) => s.org_id), pick: () => ({ script }) }, presentHost);

  const titleEl = h('h1', { class: 'hb-title' });
  const titleSub = h('div', { class: 'hb-title-roman dim', lang: 'ne-Latn' });
  const words = h('div', { class: 'hb-words' });
  const switchHost = h('div');
  // Roman letters are Ainos's spelling of the words, so the page says so.
  const romanNote = h('p', { class: 'hb-roman-note dim small', lang: 'en' }, t('hbRomanNote'));
  const hasNepali = hasDevanagari(d.song.title) || [...byLabel.values()].some((s) => s.lines.some(hasDevanagari));
  const render = () => {
    romanNote.hidden = script === 'devanagari' || !hasNepali;
    titleEl.textContent = titleIn(d.song.title, script);
    titleEl.lang = script === 'roman' ? 'ne-Latn' : d.hymnal.language;
    titleSub.textContent = script === 'both' && hasDevanagari(d.song.title) ? romanize(d.song.title) : '';
    titleSub.hidden = !titleSub.textContent;
    clear(switchHost).append(scriptSwitch(script, (s) => { script = s; setScript(s); render(); }));
    clear(words);
    if (!order.length) { words.append(h('p', { class: 'muted' }, t('hbNoWords'))); return; }
    const shown = new Set();
    for (const label of order) {
      // A section sung again (the chorus after each verse) is named, not printed twice.
      if (shown.has(label)) { words.append(h('p', { class: 'hb-repeat dim' }, t('hbRepeat', { section: sectionName(label) }))); continue; }
      shown.add(label);
      words.append(h('section', { class: `hb-section sec-${label[0]}` },
        h('h2', { class: 'hb-section-label' }, sectionName(label)),
        wordLines(byLabel.get(label).lines.filter((l) => l.trim()), script)));
    }
  };

  const nav = (n, key, ic) => (n == null
    ? h('span', { class: 'icon-btn hb-page', 'aria-hidden': 'true' })
    : h('a', { class: 'icon-btn hb-page', href: `${base}/${n}`, 'aria-label': `${t(key)}: ${t('hbHymnNumber', { n })}`, title: t(key) }, icon(ic)));

  el.append(
    h('header', { class: 'hb-head' },
      h('div', { class: 'hb-kind' }, h('a', { href: base }, icon('book'), d.hymnal.name), h('span', { class: 'ch-dot' }, '·'), t('hbHymnNumber', { n: d.number })),
      h('div', { class: 'hb-title-row' }, nav(d.prev, 'hbPrev', 'chevron-left'), h('div', { class: 'hb-title-box' }, titleEl, titleSub), nav(d.next, 'hbNext', 'chevron-right')),
      d.song.artist ? h('div', { class: 'dim small', lang: d.hymnal.language }, d.song.artist) : null),
    h('div', { class: 'hb-tools' }, switchHost, h('div', { class: 'hb-listen-box' }, listen, item ? h('span', { class: 'source-actions' }, app.likeButton(item), app.moreButton(item)) : null, addListen, presentHost, listenNote)),
    words,
    h('footer', { class: 'hb-foot' }, romanNote, creditLine(d.hymnal.credit)),
    h('p', {}, h('a', { class: 'btn btn-ghost btn-sm', href: base }, t('hbBack'))));
  render();

  // ← and → page through the book (not while typing in a field, or with a dialog or menu open).
  const onKey = (e) => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') || document.querySelector('dialog[open], .menu')) return;
    const n = e.key === 'ArrowLeft' ? d.prev : e.key === 'ArrowRight' ? d.next : null;
    if (n != null) { e.preventDefault(); location.hash = `${base}/${n}`; }
  };
  document.addEventListener('keydown', onKey);
  return () => document.removeEventListener('keydown', onKey);
}
