// The hymnbook (spec 5.8): a numbered hymnal opened like the printed book.
// Look a hymn up by number (12 or १२) or by title (in Devanagari or English
// letters), read its words in Devanagari, Roman letters or both, page to the
// next hymn, and listen to it once it has a recording (a YouTube source on its
// song; until then the Listen button says there is none yet).
//
// Routes: #/hymnbook (the one book, or a list), #/hymnbook/<id> (its index),
// #/hymnbook/<id>/<number> (one hymn).
import { h, icon, clear, safely, toast, formDialog } from './ui.js';
import { api, youtubeTrack } from './api.js';
import { t, sectionName } from './i18n.js';
import { parseHymnNumber } from './hymn-number.js';
import { romanize, hasDevanagari, SCRIPTS } from './translit.js';
import { presentButton } from './present-song.js';
import { addVideo } from './catalog-admin.js';
import { inAdminMode, adminModeButton } from './admin-mode.js';
import { playableFirst } from './youtube.js';
import { creditLine, hymnAttribution } from './hymn-attribution.js';

const enc = encodeURIComponent;
const SCRIPT_KEY = 'ainos.hymnScript';
const SCRIPT_LABEL = { devanagari: 'scriptDevanagari', roman: 'scriptRoman', both: 'scriptBoth' };
const SCRIPT_NAME = { devanagari: 'scriptDevanagariName', roman: 'scriptRomanName', both: 'scriptBothName' };
const MAX_LISTED = 300;

export const getScript = () => { try { const s = localStorage.getItem(SCRIPT_KEY); return SCRIPTS.includes(s) ? s : 'devanagari'; } catch { return 'devanagari'; } };
const setScript = (s) => { try { localStorage.setItem(SCRIPT_KEY, s); } catch { /* storage blocked */ } };

/** Lowercase, accents and spaces folded, for matching what someone types against a title. */
const fold = (s) => String(s ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** Called once when the app starts: the Hymnbook link shows only when a hymnbook is there to open (always for a catalog admin, who may turn on admin mode there). */
export async function onStart(app) {
  let list = [];
  try { list = await api.get('/api/hymnals'); } catch { /* the link just stays hidden */ }
  app.hymnals = list;
  for (const id of ['nav-hymnbook', 'mnav-hymnbook']) {
    const el = document.getElementById(id);
    if (el) el.hidden = !list.length && !isCatalogAdmin(app);
  }
}

const isCatalogAdmin = (app) => !!app.me?.is_admin && !app.me.is_demo;

// Hymns awaiting permission are only ever sent to a catalog admin in admin
// mode (server/hymnal-routes.js); these mark them, so they aren't mistaken for public ones.
const PENDING = 'pending_permission';
const STATUS_OPTIONS = [[PENDING, 'amStatusPending'], ['public_domain', 'amStatusPublicDomain'], ['licensed', 'amStatusLicensed'], ['committee_attributed', 'amStatusCommittee'], ['restricted', 'amStatusRestricted']];
// small: the index's one-word tag (the full wording is its tooltip and accessible name).
const statusBadge = (status, { small = false } = {}) => {
  const key = status === PENDING ? 'pendingBadge' : status === 'restricted' ? 'restrictedBadge' : null;
  if (!key) return null;
  const full = t(key);
  return h('span', { class: `pending-badge${small ? ' pending-badge-sm' : ''}`, title: `${full}. ${t(`${key}Help`)}`, 'aria-label': full }, small ? t(`${key}Short`) : full);
};

/** For a catalog admin: whether admin mode is on, with the button that turns it on or off. */
function adminModeCard(app) {
  if (!isCatalogAdmin(app)) return null;
  const on = inAdminMode(app);
  return h('div', { class: 'box hb-admin' }, h('p', { class: 'small' }, t(on ? 'amShelfOn' : 'amShelfOff')), adminModeButton(app));
}

/**
 * Admin mode, on one of the catalog's hymnbooks: whether listeners can read
 * it, with the button that makes it public (recording the permission and the
 * credit line, and clearing its held hymns) or hides it again.
 */
function publishCard(app, book) {
  if (!inAdminMode(app) || !book.global) return null;
  const url = `/api/admin/hymnals/${enc(book.id)}/public`;
  const makePublic = safely(async () => {
    const r = await formDialog({
      title: t('hbPubTitle'), intro: t('hbPubIntro'), submitLabel: t('hbPubSubmit'), wide: true,
      fields: [
        { name: 'permission', label: t('hbPubPermission'), type: 'textarea', rows: 4, max: 1000, min: 10, required: true, help: t('hbPubPermissionHelp') },
        { name: 'credit', label: t('hbPubCredit'), max: 300, required: true, value: book.credit?.text || '', help: t('hbPubCreditHelp') },
        { name: 'status', label: t('hbPubStatus'), type: 'select', value: 'committee_attributed', options: [['committee_attributed', t('amStatusCommittee')], ['public_domain', t('amStatusPublicDomain')], ['licensed', t('amStatusLicensed')]] },
        { name: 'confirm', label: t('hbPubConfirm'), type: 'checkbox', required: true },
      ],
      onSubmit: (v) => api.put(url, { permission: v.permission, credit: v.credit, status: v.status, confirm: v.confirm === true }),
    });
    if (!r) return;
    toast(r.hymns === 1 ? t('hbPubDone1') : t('hbPubDone', { n: r.hymns }));
    app.hymnals = null;
    await onStart(app);
    app.route();
  });
  const makePrivate = safely(async () => {
    const r = await formDialog({ title: t('hbPrivTitle'), intro: t('hbPrivIntro'), submitLabel: t('hbPrivSubmit'), danger: true, onSubmit: () => api.del(url) });
    if (!r) return;
    toast(t('hbPrivDone'));
    await onStart(app);
    app.route();
  });
  // A public hymnbook can still hold hymns back (added later, awaiting permission): the same dialog clears them.
  const held = book.public ? (book.entries || []).filter((e) => e.status === 'pending_permission').length : 0;
  return h('div', { class: 'box hb-admin hb-publish' },
    h('p', { class: 'small' }, book.public ? null : h('span', { class: 'pending-badge' }, t('hbNotPublic')), book.public ? null : ' ', t(book.public ? 'hbPubShown' : 'hbPubHidden')),
    held ? h('button', { type: 'button', class: 'btn btn-sm btn-primary', onclick: makePublic }, t(held === 1 ? 'hbPubHeld1' : 'hbPubHeld', { n: held })) : null,
    h('button', { type: 'button', class: `btn btn-sm ${book.public ? 'btn-ghost' : 'btn-primary'}`, onclick: book.public ? makePrivate : makePublic }, t(book.public ? 'hbMakePrivate' : 'hbMakePublic')));
}

/** A catalog hymn's rights status, changed by an admin in admin mode (e.g. once its permission is given). */
function statusControl(app, d) {
  const current = d.attribution?.copyright_status || '';
  const select = h('select', { class: 'lang-select hb-status-select', 'aria-label': t('amStatus') },
    (STATUS_OPTIONS.some(([v]) => v === current) ? [] : [h('option', { value: '', selected: true }, '—')]).concat(
      STATUS_OPTIONS.map(([v, key]) => h('option', { value: v, selected: v === current }, t(key)))));
  const save = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: true }, t('save'));
  select.addEventListener('change', () => { save.disabled = !select.value || select.value === current; });
  save.addEventListener('click', safely(async () => {
    save.disabled = true;
    const r = await api.put(`/api/admin/songs/${enc(d.song.id)}/copyright-status`, { status: select.value });
    toast(t(r.public ? 'amStatusSavedPublic' : r.pending ? 'amStatusSavedPending' : 'amStatusSavedHidden'));
    app.route();
  }));
  return h('div', { class: 'hb-status' }, h('span', { class: 'small dim' }, t('amStatus')), select, save);
}

/** A row of chips: Devanagari / Roman / Both. */
export function scriptSwitch(current, onChange, { label = t('hbScript') } = {}) {
  return h('div', { class: 'chips hb-script', role: 'group', 'aria-label': label },
    SCRIPTS.map((s) => h('button', {
      type: 'button', class: `chip${s === current ? ' active' : ''}`, 'aria-pressed': String(s === current), title: t(SCRIPT_NAME[s]),
      lang: s === 'devanagari' ? 'ne' : null, onclick: () => { if (s !== current) onChange(s); },
    }, t(SCRIPT_LABEL[s]))));
}

export { creditLine }; // the church page shows a hymnal's credit too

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
  return index(el, hymnalId, params, app);
}

/** #/hymnbook: straight to the one hymnbook, or a list when there are several (always a list for a catalog admin, with admin mode). */
async function shelf(el, app) {
  const list = await api.get('/api/hymnals');
  app.hymnals = list;
  const admin = adminModeCard(app);
  if (list.length === 1 && !admin) { location.replace(`#/hymnbook/${enc(list[0].id)}`); return; }
  if (!list.length) {
    el.append(admin, h('div', { class: 'empty' }, icon('book', 'icon empty-ic'), h('h1', {}, t('hbNone')), h('p', {}, t('hbNoneSub'))));
    return;
  }
  el.append(h('h1', { class: 'hb-shelf-title' }, t('navHymnbook')), admin,
    h('ul', { class: 'hb-shelf' }, list.map((x) => h('li', {}, h('a', { class: 'hb-book', href: `#/hymnbook/${enc(x.id)}` },
      icon('book', 'icon hb-book-ic'), h('span', { class: 'hb-book-name', lang: x.language }, x.name),
      x.pending ? h('span', { class: 'pending-badge pending-badge-sm' }, t('hbPendingCount', { n: x.pending })) : null,
      x.public === false ? h('span', { class: 'pending-badge pending-badge-sm', title: t('hbNotPublicHelp') }, t('hbNotPublic')) : null,
      h('span', { class: 'dim small' }, x.entries === 1 ? t('hbHymn1') : t('hbHymns', { n: x.entries })))))));
}

/** #/hymnbook/<id>: the index, with "number or title" lookup. */
async function index(el, hymnalId, params, app) {
  const book = await api.get(`/api/hymnals/${enc(hymnalId)}`);
  const entries = book.entries.map((e) => ({ ...e, roman: hasDevanagari(e.title) ? romanize(e.title) : '', key: fold(`${e.title} ${hasDevanagari(e.title) ? romanize(e.title) : ''}`) }));
  // Admin mode: a book whose hymns all share a held status says so once; a mixed one marks each held hymn.
  const allHeld = entries.length > 0 && entries.every((e) => e.status === entries[0].status) ? statusBadge(entries[0].status) : null;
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
          e.roman ? h('span', { class: 'hb-entry-roman dim small', lang: 'ne-Latn' }, e.roman) : null),
        allHeld ? null : statusBadge(e.status, { small: true }))));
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
      h('div', { class: 'dim small' }, entries.length === 1 ? t('hbHymn1') : t('hbHymns', { n: entries.length })),
      allHeld ? h('div', { class: 'hb-badge-row' }, allHeld, ' ', h('span', { class: 'dim small' }, t('hbAllHeld'))) : null),
    publishCard(app, book) || (book.public === false ? h('p', { class: 'box hb-admin hb-admin-note small' }, h('span', { class: 'pending-badge' }, t('hbNotPublic')), ' ', t('hbNotPublicHelp')) : null),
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
  // Words only an admin in admin mode may read: marked, and not played, presented, liked or shared.
  const adminOnly = !!d.admin_only;
  const status = d.attribution?.copyright_status || null;
  const badge = status === PENDING || (adminOnly && status === 'restricted') ? statusBadge(status)
    : adminOnly ? h('span', { class: 'pending-badge', title: t('hbNotPublicHelp') }, t('hbNotPublic')) : null;
  const statusBox = inAdminMode(app) && !d.org_song ? statusControl(app, d) : null;

  // Listen: the hymn's YouTube recording when it has one (the owner adds the links).
  const video = playableFirst(d.sources || []).find((s) => s.source === 'youtube' && s.youtube); // one YouTube refused here lately only if it has no other
  const hymnSong = { id: d.song.id, name: d.song.title, artist: { name: d.song.artist || d.hymnal.name }, language: d.song.language, sources: [video] };
  const item = video ? youtubeTrack(hymnSong, video) : null;
  const listen = video
    ? h('button', { type: 'button', class: 'btn btn-primary hb-listen', onclick: () => app.playYouTube(hymnSong, video) }, icon('play'), t('hbListen'))
    : h('button', { type: 'button', class: 'btn btn-ghost hb-listen', disabled: true, 'aria-describedby': 'hb-listen-note' }, icon('play'), t('hbListen'));
  // A catalog admin gives a hymn its recording from its own page (not a church's own hymn: its songs aren't the catalog's).
  const addListen = !app.me?.is_admin || video || d.org_song || adminOnly ? null : h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: safely(async () => { if (await addVideo(d.song)) app.route(); }) }, icon('plus'), t('caAddVideo'));
  const listenNote = video ? null : h('span', { class: 'dim small', id: 'hb-listen-note' }, t(adminOnly ? 'hbAdminOnlyListen' : 'hbListenSoon'));

  // For people who run slides in a church: this hymn, in the script shown here.
  const presentHost = h('span', { class: 'hb-present' });
  if (order.length && !adminOnly) presentButton({ songId: d.song.id, orgIds: d.sections.some((s) => !s.org_id) ? null : d.sections.map((s) => s.org_id), pick: () => ({ script }) }, presentHost);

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
      d.song.artist ? h('div', { class: 'dim small', lang: d.hymnal.language }, d.song.artist) : null,
      badge ? h('div', { class: 'hb-badge-row' }, badge) : null),
    statusBox,
    h('div', { class: 'hb-tools' }, switchHost, h('div', { class: 'hb-listen-box' }, listen, item ? h('span', { class: 'source-actions' }, app.likeButton(item), app.moreButton(item)) : null, addListen, presentHost, listenNote)),
    words,
    // Its credits: number and book, writer and translator, rights, and the hymnal's credit line.
    h('footer', { class: 'hb-foot' }, romanNote, hymnAttribution(d.attribution, { language: d.song.language }) || creditLine(d.hymnal.credit)),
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
