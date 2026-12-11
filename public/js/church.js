// Church views (Phase 5): the dashboard ("This Sunday" header, setlist editor,
// paste-lyrics dialog, slide preview strip) and one setlist. Everything is
// saved on the server; the server checks every permission again, so the
// buttons shown here are only a convenience.
import { h, icon, clear, toast, formDialog, safely } from './ui.js';
import { api } from './api.js';
import { t, getSongLang, UI_LOCALE, errorText, sectionName } from './i18n.js';
import { num, plural, enc, orgUrl, songHref, arrangementName, foldTitle, fmtDate, rememberChurch, openDialog, field, slideThumb, pasteLyrics, loadChurch } from './church-ui.js';
import { settingsCard, activityCard } from './church-admin.js';
import { songsCard } from './church-songs.js';
import { parseReference, referenceName } from './bible-ref.js';
import { parseHymnNumber } from './hymn-number.js';
import { openPresentDialog } from './present/present.js';
import { bgPicker, bgPreview, styleName as describeStyle } from './present/bg-picker.js';
import { addLyricsDialog, lyricsItem } from './present/add-lyrics.js';
import { orderRows, orderText } from './order-text.js';
import { forgetSyncTargets } from './tapsync.js';
import { getScript, scriptSwitch, creditLine } from './hymnbook.js';
import { romanize, hasDevanagari, SCRIPTS } from './translit.js';

const CHURCH_DEMO = 'church-demo';
const isChurchDemo = (app) => app?.me?.username?.toLowerCase() === CHURCH_DEMO;
const READINGS = ['PSA.100.4-5', 'PSA.23', 'PSA.95.1-7', 'ISA.40.28-31', 'MAT.5.3-12', 'JHN.3.16-17', 'ROM.12.1-2', 'PHP.4.6-7'];

function nextSundayUtc() {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7));
  return d.toISOString().slice(0, 10);
}

// ---------------------------------------------------------------- start

/** The Church links: in the sidebar, and on a phone in the bottom bar (in place of "Under the hood", which the account menu has too). */
function showChurchNav(on) {
  for (const id of ['nav-church', 'mnav-church']) {
    const link = document.getElementById(id);
    if (link) link.hidden = !on;
  }
  const internals = document.getElementById('mnav-internals');
  if (internals) internals.hidden = on;
}

/** Called once when the app starts, with the signed-in user in app.me. */
export async function onStart(app) {
  const demo = isChurchDemo(app);
  let orgs = [];
  try { orgs = await api.get('/api/me/orgs'); } catch { /* the nav link just stays hidden */ }
  // Everyone but the listener demo sees it: a member goes to their church, anyone else can create one.
  showChurchNav(!!(orgs.length || demo || !app.me?.is_demo));
  // The shared-demo banner (app.js) is up by now; for the church demo it says what this demo shares.
  if (demo) {
    const text = document.querySelector('#demo-banner .demo-banner-text > span');
    if (text) text.textContent = t('chDemoBanner');
  }
}

// ---------------------------------------------------------------- dialogs

/**
 * Pick a song (global hymns + this church's songs), or a hymn from a hymnbook
 * by number or title with the script its words show in on the slides (spec 5.8).
 * onPick({ id, title, script }): script is null for a song picked from the list.
 * onCancel(): the dialog closed without a pick.
 */
async function pickSong(org, onPick, { onCancel = null } = {}) {
  const [songs, hymnals] = await Promise.all([
    api.get(orgUrl(org.id, '/songs')),
    api.get(orgUrl(org.id, '/hymnals')).catch(() => []),
  ]);
  let dlg;
  let picked = false;
  const pick = (s) => { picked = true; dlg.close(); onPick(s); };
  const watch = () => { if (onCancel) dlg.addEventListener('close', () => { if (!picked) onCancel(); }); };
  const songsPane = songList(songs, (s) => pick({ id: s.id, title: s.title, script: null }));
  const intro = h('p', { class: 'muted small ch-modal-intro' }, t('chPickSongSub'));
  if (!hymnals.length) {
    dlg = openDialog({ title: t('chAddSong'), body: [intro, songsPane.el] });
    watch();
    songsPane.focus();
    return;
  }
  const bookPane = hymnPicker(org, hymnals, pick);
  const panes = { hymnbook: bookPane, songs: songsPane };
  const tabs = {};
  const show = (name) => {
    for (const [k, p] of Object.entries(panes)) {
      p.el.hidden = k !== name;
      tabs[k].setAttribute('aria-selected', String(k === name));
      tabs[k].classList.toggle('active', k === name);
      tabs[k].tabIndex = k === name ? 0 : -1;
    }
    panes[name].focus();
  };
  for (const [k, key] of [['hymnbook', 'chFromHymnbook'], ['songs', 'chFromSongs']]) {
    tabs[k] = h('button', { type: 'button', role: 'tab', class: 'chip', id: `ch-pick-tab-${k}`, 'aria-controls': `ch-pick-pane-${k}`, onclick: () => show(k) }, t(key));
    panes[k].el.id = `ch-pick-pane-${k}`;
    panes[k].el.setAttribute('role', 'tabpanel');
    panes[k].el.setAttribute('aria-labelledby', `ch-pick-tab-${k}`);
  }
  const tablist = h('div', { class: 'chips ch-pick-tabs', role: 'tablist', 'aria-label': t('chAddSong') }, tabs.hymnbook, tabs.songs);
  // Arrow keys move between the two tabs.
  tablist.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const name = tabs.hymnbook.getAttribute('aria-selected') === 'true' ? 'songs' : 'hymnbook';
    show(name);
    tabs[name].focus();
  });
  songsPane.el.prepend(intro);
  dlg = openDialog({ title: t('chAddSong'), body: [tablist, bookPane.el, songsPane.el] });
  watch();
  show('hymnbook');
}

/** The Songs pane: filter, or type a hymn number when the church has picked a hymnal. */
function songList(songs, pick) {
  const numbered = songs.some((s) => s.hymn_number);
  const ph = t(numbered ? 'chSearchSongsOrHymn' : 'chSearchSongs');
  const filter = h('input', { class: 'ch-input', type: 'search', placeholder: ph, 'aria-label': ph });
  const list = h('ul', { class: 'ch-picklist' });
  const render = () => {
    const q = filter.value.trim().toLowerCase();
    const n = numbered ? parseHymnNumber(q) : null;
    const hymn = n ? songs.filter((s) => s.hymn_number === n) : [];
    const shown = [...hymn, ...songs.filter((s) => !hymn.includes(s) && (!q || `${s.title} ${s.artist}`.toLowerCase().includes(q)))];
    clear(list);
    if (!shown.length) list.append(h('li', { class: 'dim small' }, t('chNoSongs')));
    for (const s of shown) {
      const sub = [s.hymn_number ? t('chHymnNumber', { n: num(s.hymn_number) }) : '', s.artist || ''].filter(Boolean).join(' · ');
      list.append(h('li', {}, h('button', { type: 'button', class: 'ch-pick', onclick: () => pick(s) },
        h('div', { class: `ch-art ch-art-${s.org_song ? 'pasted' : 'song'}` }, icon('play')),
        h('span', { class: 'ch-pick-main' }, h('span', { class: 'ch-row-title' }, s.title), h('span', { class: 'ch-row-sub' }, sub)),
        h('span', { class: 'ch-pick-add' }, icon('plus'), t('chAdd')))));
    }
  };
  // Add by number: Enter adds the hymn when the number matches exactly one song.
  filter.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter') return;
    const n = numbered ? parseHymnNumber(filter.value) : null;
    const hymn = n ? songs.filter((s) => s.hymn_number === n) : [];
    if (hymn.length === 1) { e.preventDefault(); pick(hymn[0]); }
  });
  filter.addEventListener('input', render);
  render();
  return { el: h('div', { class: 'ch-pick-pane' }, filter, list), focus: () => filter.focus() };
}

/**
 * The Hymnbook pane: which hymnbook (when there are several), a number or
 * title, and how the words show on the slides (Devanagari, Roman or both).
 */
function hymnPicker(org, hymnals, pick) {
  const MAX = 100;
  let script = getScript();
  let book = null;
  const first = hymnals.find((x) => x.id === org.hymnal?.id) || hymnals[0];
  const bookSel = hymnals.length > 1
    ? h('select', { class: 'ch-input', 'aria-label': t('chFromHymnbook') }, hymnals.map((x) => h('option', { value: x.id, selected: x.id === first.id }, x.name)))
    : null;
  const find = h('input', { class: 'ch-input', type: 'search', placeholder: t('hbFind'), 'aria-label': t('hbFind'), autocomplete: 'off', spellcheck: 'false' });
  const list = h('ul', { class: 'ch-picklist' });
  const note = h('p', { class: 'dim small ch-pick-note', role: 'status' });
  const switchHost = h('div', { class: 'ch-pick-script' });
  const creditHost = h('div', { class: 'ch-pick-credit' });

  const matches = () => {
    if (!book) return [];
    const n = parseHymnNumber(find.value.trim());
    if (n) return book.entries.filter((e) => e.number === n);
    const f = foldTitle(find.value);
    return f ? book.entries.filter((e) => e.key.includes(f)) : book.entries;
  };
  const add = (e) => pick({ id: e.song_id, title: e.title, script });
  const render = () => {
    clear(list);
    if (!book) return;
    const shown = matches();
    for (const e of shown.slice(0, MAX)) {
      const roman = script === 'roman' && e.roman;
      const sub = [t('chHymnNumber', { n: num(e.number) }), script === 'both' ? e.roman : ''].filter(Boolean).join(' · ');
      list.append(h('li', {}, h('button', { type: 'button', class: 'ch-pick', onclick: () => add(e) },
        h('div', { class: 'ch-art ch-art-hymn' }, String(e.number)),
        h('span', { class: 'ch-pick-main' },
          h('span', { class: 'ch-row-title', lang: roman ? 'ne-Latn' : book.language }, roman ? e.roman : e.title),
          h('span', { class: 'ch-row-sub' }, sub)),
        h('span', { class: 'ch-pick-add' }, icon('plus'), t('chAdd')))));
    }
    note.textContent = !shown.length ? t('hbNoMatch') : shown.length > MAX ? t('hbShowing', { shown: MAX, total: shown.length }) : '';
  };
  const renderSwitch = () => clear(switchHost).append(
    h('span', { class: 'ch-field-label' }, t('chHymnScript')),
    scriptSwitch(script, (s) => { script = s; renderSwitch(); render(); }, { label: t('chHymnScript') }));
  const load = async (id) => {
    book = null;
    render();
    const b = await api.get(orgUrl(org.id, `/hymnals/${enc(id)}`));
    book = { ...b, entries: b.entries.map((e) => {
      const roman = hasDevanagari(e.title) ? romanize(e.title) : '';
      return { ...e, roman, key: foldTitle(`${e.title} ${roman}`) };
    }) };
    clear(creditHost).append(creditLine(book.credit, 'ch-credit') || '');
    render();
  };
  find.addEventListener('input', render);
  // Enter adds the hymn with that number, or the only one the title matches.
  find.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !book) return;
    const hits = matches();
    const hit = (parseHymnNumber(find.value) || hits.length === 1) ? hits[0] : null;
    if (hit) { e.preventDefault(); add(hit); }
  });
  bookSel?.addEventListener('change', safely(() => load(bookSel.value)));
  renderSwitch();
  safely(() => load(first.id))();
  const el = h('div', { class: 'ch-pick-pane' },
    h('p', { class: 'muted small ch-modal-intro' }, t('chPickHymnSub')),
    bookSel, find, switchHost, note, list, creditHost);
  return { el, focus: () => find.focus() };
}

/** A Scripture reading, as people write it ("Psalm 23:1-4"); the server gets the USFM form and checks it again. */
function pickScripture(onPick) {
  const input = h('input', { class: 'ch-input', type: 'text', maxlength: '40', placeholder: t('chScriptureRefPh'), autocomplete: 'off', spellcheck: 'false' });
  const ok = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, t('chAddToSetlist'));
  let dlg;
  const error = h('p', { class: 'form-error', role: 'alert' });
  const done = (ref) => {
    if (!ref.trim()) return;
    const usfm = parseReference(ref);
    if (!usfm) { error.textContent = t('chScriptureBad'); input.focus(); return; }
    dlg.close();
    onPick(usfm);
  };
  ok.addEventListener('click', () => done(input.value));
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); done(input.value); } });
  const suggestions = h('ul', { class: 'ch-chips' }, READINGS.map((ref) => h('li', {},
    h('button', { type: 'button', class: 'ch-chip', onclick: () => done(ref) }, referenceName(ref)))));
  dlg = openDialog({
    title: t('chAddScripture'),
    body: h('div', { class: 'ch-form' }, field(t('chScriptureRef'), input), error, h('p', { class: 'dim small' }, t('chScriptureHelp')),
      h('h3', { class: 'ch-modal-h' }, t('chReadings')), suggestions),
    actions: [h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => dlg.close() }, t('cancel')), ok],
  });
  input.focus();
}

/** A text slide: a welcome, an announcement. */
function addTextSlide(onAdd) {
  const text = h('textarea', { class: 'ch-input', rows: '5', maxlength: '500', placeholder: t('chTextBodyPh') });
  const preview = h('div', { class: 'ch-text-preview' });
  const ok = h('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: true }, t('chAddToSetlist'));
  const lines = () => text.value.split('\n').map((l) => l.trim()).filter(Boolean);
  text.addEventListener('input', () => {
    ok.disabled = !lines().length;
    clear(preview);
    if (lines().length) preview.append(slideThumb({ lines: lines() }, 1, { kind: 'text', caption: t('chKindText') }));
  });
  const dlg = openDialog({
    title: t('chAddText'),
    body: h('div', { class: 'ch-form' }, field(t('chTextBody'), text), preview),
    actions: [h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => dlg.close() }, t('cancel')), ok],
  });
  ok.addEventListener('click', () => { if (!lines().length) return; dlg.close(); onAdd(lines().join('\n')); });
  text.focus();
}

// ---------------------------------------------------------------- editor

const KIND_ICON = { song: 'play', scripture: 'library', text: 'queue', blank: 'nowplaying' };
const KIND_LABEL = { song: 'chKindSong', scripture: 'chKindScripture', text: 'chKindText', blank: 'chKindBlank' };
const SCRIPT_NAME = { devanagari: 'scriptDevanagariName', roman: 'scriptRomanName', both: 'scriptBothName' };
const itemTitle = (it) => it.title || t(KIND_LABEL[it.kind]);
/** What the server takes back for an item. */
const itemBody = ({ kind, song_id, arrangement_id, source_id, usfm_ref, text, script }) => ({ kind, song_id, arrangement_id, source_id, usfm_ref, text, script });

/** The dashboard for one setlist of one church: header, editor, slide strip. */
async function renderEditor(el, { org, orgs, setlistId, setlists, app, onChurchChange }) {
  const can = (p) => org.permissions.includes(p);
  let setlist = await api.get(orgUrl(org.id, `/setlists/${enc(setlistId)}`));
  let slides = null;

  const summary = h('p', { class: 'ch-summary' });
  const presentBtn = can('projection.run') ? h('button', { type: 'button', class: 'btn btn-primary ch-present' }, icon('play'), t('chPresent')) : null;
  presentBtn?.addEventListener('click', safely(async () => {
    if (!setlist.items.length) { toast(t('chNothingToPresent')); return; }
    const deck = await api.get(orgUrl(org.id, `/setlists/${enc(setlist.id)}/slides`));
    // A background picked in the Present dialog, or changed live, is saved with the setlist (quietly: a toast would show on the projector).
    openPresentDialog({ title: deck.setlist.name, items: deck.items, style: deck.style }, { onStyle: can('setlist.edit') ? (style) => saveStyle(style, { quiet: true }) : null, onKeepLyrics: keepLyrics, onPickSong: pickSongLive });
  }));

  // Lyrics added during a presentation, kept: one of the church's songs, put in this setlist
  // after the item that was showing (or at the end). Only for those who may edit both.
  // afterItemIds: the presentation's items from the one showing backwards; the first this
  // setlist knows is the place (lyrics added live and not kept aren't in it). liveId: the
  // presentation's id for the added item, so lyrics added after it go after it here too.
  // memo: one dialog's; a retry after a failure reuses the song (and place) already saved.
  const keepLyrics = can('song.edit') && can('setlist.edit') ? async ({ title, text, afterItemIds = [], liveId = null, memo = {} }) => {
    try {
      const key = `${title}\n${text}`;
      if (memo.key !== key) Object.assign(memo, { key, songId: null, itemId: null });
      memo.songId ||= (await api.post(orgUrl(org.id, '/songs'), { title, text, language: hasDevanagari(text) ? 'ne' : org.default_language })).id;
      if (!memo.itemId) {
        // The setlist as it is now (another page may have changed it), keeping a background still being saved.
        const fresh = await api.get(orgUrl(org.id, `/setlists/${enc(setlist.id)}`));
        if (styleTimer) fresh.style = setlist.style;
        setlist = fresh;
        const placed = setlist.items.find((x) => x.song_id === memo.songId); // an earlier try got this far
        if (placed) memo.itemId = placed.id;
        else {
          const items = [...setlist.items];
          let i = -1;
          for (const a of afterItemIds) {
            const id = idNow.has(a) ? idNow.get(a) : a;
            i = id ? items.findIndex((x) => x.id === id) : -1;
            if (i >= 0) break;
          }
          const at = i >= 0 ? i + 1 : items.length;
          items.splice(at, 0, { kind: 'song', song_id: memo.songId });
          await save(items);
          memo.itemId = setlist.items.find((x) => x.song_id === memo.songId)?.id || null;
        }
      }
      if (liveId && memo.itemId) idNow.set(liveId, memo.itemId);
    } catch (err) { throw new Error(errorText(err)); }
  } : null;
  // "Add song" while presenting: the same picker (hymn numbers too), that song's slides for this church.
  const pickSongLive = () => new Promise((resolve, reject) => {
    pickSong(org, (s) => {
      api.get(orgUrl(org.id, `/songs/${enc(s.id)}/slides${s.script ? `?script=${enc(s.script)}` : ''}`))
        .then(({ item }) => resolve(item), (err) => reject(new Error(errorText(err))));
    }, { onCancel: () => resolve(null) }).catch((err) => reject(new Error(errorText(err))));
  });
  // Words that aren't in any song yet, straight onto the screen: paste, then the Present dialog.
  const presentLyrics = () => {
    const memo = {}; // this dialog's (see keepLyrics)
    addLyricsDialog({
      heading: t('prPresentLyricsTitle'), place: false, style: setlist.style, submitLabel: t('prPresentLyricsNext'),
      keepLabel: keepLyrics ? t('prLyricsKeep') : null,
      onAdd: async ({ title, text, keep }) => {
        const item = lyricsItem(title, text, `lyrics-${Date.now().toString(36)}`);
        if (keep) await keepLyrics({ title: item.title, text, liveId: item.id, memo });
        setTimeout(() => openPresentDialog({ title: item.title, items: [item], style: setlist.style }, { onKeepLyrics: keepLyrics, onPickSong: pickSongLive }), 0);
        return true;
      },
    });
  };
  const lyricsBtn = can('projection.run') ? h('button', { type: 'button', class: 'btn btn-ghost ch-present-lyrics', onclick: presentLyrics }, icon('plus'), t('prPresentLyrics')) : null;

  // The slides' background, saved with the setlist. Changes come quickly from a picker, so the save waits for a pause.
  let styleTimer = 0;
  const saveStyle = (style, { quiet = false } = {}) => {
    setlist.style = style;
    if (slides) slides.style = style;
    renderStrip();
    showStyle();
    clearTimeout(styleTimer);
    const mine = setTimeout(async () => {
      try {
        await api.patch(orgUrl(org.id, `/setlists/${enc(setlist.id)}`), { style });
        if (!quiet) toast(t('prBgSaved'));
      } catch (err) { toast(errorText(err), { error: true }); }
      if (styleTimer === mine) styleTimer = 0; // a newer choice made during the save is still on its way
    }, 700);
    styleTimer = mine;
  };
  const styleSwatch = h('span', { class: 'ch-bg-swatch' });
  const styleName = h('span', { class: 'ch-bg-name' });
  const showStyle = () => {
    clear(styleSwatch).append(bgPreview(setlist.style));
    styleName.textContent = describeStyle(setlist.style);
  };
  const styleBtn = can('setlist.edit') ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => {
    const picker = bgPicker(setlist.style, (style) => saveStyle(style));
    openDialog({ title: t('prBackground'), body: picker.el, wide: true });
  } }, t('prBgChange')) : null;
  const styleRow = h('div', { class: 'ch-bg-row' }, h('span', { class: 'ch-bg-label' }, t('prBackground')), styleSwatch, styleName, styleBtn);
  const nameEl = h('strong', {});
  const dateEl = h('span', {});
  const sundayEl = h('span', { class: 'ch-pill', hidden: true }, t('chThisSunday'));
  const header = h('header', { class: 'ch-head' },
    h('div', { class: 'ch-badge' }, icon('library')),
    h('div', { class: 'ch-head-text' },
      h('div', { class: 'ch-eyebrow' }, t(`chRole_${org.role}`), churchSwitcher(orgs, org, onChurchChange)),
      h('h1', { class: 'ch-name' }, org.name),
      h('div', { class: 'ch-date' }, sundayEl, nameEl, h('span', { class: 'ch-dot' }, '·'), dateEl),
      summary),
    h('div', { class: 'ch-head-btns' }, lyricsBtn, presentBtn));

  const list = h('ol', { class: 'ch-list' });
  const strip = h('div', { class: 'ch-strip' });
  const stripCount = h('span', { class: 'ch-count' });

  // Every change replaces the whole item list on the server, which answers with the saved setlist.
  // The items come back in the order sent but with new ids; idNow follows an id a running
  // presentation knows (its deck was fetched before) to the item's id now.
  const idNow = new Map();
  const save = async (items) => {
    const next = await api.put(orgUrl(org.id, `/setlists/${enc(setlist.id)}/items`), { items: items.map(itemBody) });
    if (styleTimer) next.style = setlist.style; // a background chosen a moment ago is still on its way
    setlist = next;
    if (setlist.items.length === items.length) {
      const next = new Map(items.map((x, j) => [x.id, setlist.items[j].id]).filter(([a]) => a));
      for (const [k, v] of idNow) idNow.set(k, next.get(v) ?? null);
      for (const [a, b] of next) if (!idNow.has(a)) idNow.set(a, b);
    } else idNow.clear();
    await refresh();
  };
  const add = async (item, label) => {
    await save([...setlist.items, item]);
    toast(t('chAdded', { title: label || itemTitle(setlist.items.at(-1)) }));
  };
  const move = (i, d) => safely(async () => {
    const next = [...setlist.items];
    [next[i], next[i + d]] = [next[i + d], next[i]];
    await save(next);
    list.children[i + d]?.querySelector(`[data-btn="${d < 0 ? 'up' : 'down'}"]:not([disabled])`)?.focus();
  });

  /** Which arrangement and which recording one song item uses; '' = the usual one. */
  async function itemOptions(item, i) {
    const fields = [];
    // The church's "Default" is the usual order already.
    const arrs = item.arrangements.filter((a) => !(a.own && a.name === 'Default') || a.id === item.arrangement_id);
    if (arrs.length) fields.push({ name: 'arrangement_id', label: t('chArrangement'), type: 'select', value: item.arrangement_id || '', options: [['', t('chArrUsual')], ...arrs.map((a) => [a.id, arrangementName(a)])] });
    if (item.sources.length) fields.push({ name: 'source_id', label: t('chRecording'), type: 'select', value: item.source_id || '', help: t('chRecordingHelp'), options: [['', t('chRecordingUsual')], ...item.sources.map((s) => [s.id, [s.name, s.by].filter(Boolean).join(' · ')])] });
    await formDialog({
      title: itemTitle(item),
      fields,
      onSubmit: (v) => save(setlist.items.map((x, j) => (j === i ? { ...x, ...Object.fromEntries(Object.entries(v).map(([k, id]) => [k, id || null])) } : x))),
    });
    list.children[i]?.querySelector('[data-btn]:not([disabled])')?.focus();
  }

  function row(item, i, count) {
    // A Nepali song's words show in Devanagari, Roman letters or both (spec 5.8).
    const nepali = item.kind === 'song' && item.nepali;
    const script = item.script || 'devanagari';
    const scriptSel = nepali && can('setlist.edit')
      ? h('select', { class: 'ch-script', 'aria-label': t('chScriptFor', { title: itemTitle(item) }), title: t('chHymnScript'),
        onchange: safely(async (e) => { await save(setlist.items.map((x, j) => (j === i ? { ...x, script: e.target.value } : x))); }) },
      SCRIPTS.map((s) => h('option', { value: s, selected: s === script }, t(SCRIPT_NAME[s]))))
      : null;
    // What this item picked instead of the usual order and recording.
    const arr = item.arrangements?.find((a) => a.id === item.arrangement_id);
    const src = item.sources?.find((s) => s.id === item.source_id);
    const sub = [t(KIND_LABEL[item.kind]), item.kind === 'song' ? item.artist : null, arr ? arrangementName(arr) : null, src ? src.name : null, nepali && !scriptSel && script !== 'devanagari' ? t(SCRIPT_NAME[script]) : null,
      count ? plural('chSlides', count) : null].filter(Boolean).join(' · ');
    const choices = item.kind === 'song' && (item.arrangements?.length > 1 || item.sources?.length > 1);
    const actions = can('setlist.edit') ? h('div', { class: 'ch-row-actions' },
      choices ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${t('chItemOptions')}: ${itemTitle(item)}`, title: t('chItemOptions'), onclick: safely(() => itemOptions(item, i)) }, icon('more')) : null,
      h('button', { type: 'button', class: 'icon-btn ch-up', 'data-btn': 'up', 'aria-label': t('chMoveUp'), title: t('chMoveUp'), disabled: i === 0, onclick: move(i, -1) }, icon('chevron-left')),
      h('button', { type: 'button', class: 'icon-btn ch-down', 'data-btn': 'down', 'aria-label': t('chMoveDown'), title: t('chMoveDown'), disabled: i === setlist.items.length - 1, onclick: move(i, 1) }, icon('chevron-left')),
      h('button', { type: 'button', class: 'icon-btn ch-del', 'aria-label': t('chRemove'), title: t('chRemove'), onclick: safely(async () => {
        await save(setlist.items.filter((_, j) => j !== i));
        toast(t('chRemoved', { title: itemTitle(item) }));
      }) }, icon('close'))) : null;
    return h('li', { class: 'ch-row' },
      h('span', { class: 'ch-num' }, num(i + 1)),
      h('div', { class: `ch-art ch-art-${item.kind === 'song' && item.org_song ? 'pasted' : item.kind}` }, icon(KIND_ICON[item.kind])),
      h('div', { class: 'ch-row-main' },
        item.kind === 'song' && !item.missing ? h('a', { class: 'ch-row-title', href: songHref(org.id, item.song_id) }, itemTitle(item)) : h('span', { class: 'ch-row-title' }, itemTitle(item)),
        h('span', { class: 'ch-row-sub' }, sub)),
      scriptSel, actions);
  }

  async function refresh() {
    if (can('projection.run')) {
      try { slides = await api.get(orgUrl(org.id, `/setlists/${enc(setlist.id)}/slides`)); } catch (err) { slides = null; toast(errorText(err), { error: true }); }
    }
    const counts = new Map((slides?.items || []).map((x) => [x.id, x.slides.length]));
    const songs = setlist.items.filter((x) => x.kind === 'song').length;
    const total = [...counts.values()].reduce((a, b) => a + b, 0);
    summary.textContent = [plural('chItems', setlist.items.length), plural('chSongs', songs), slides ? plural('chSlides', total) : null].filter(Boolean).join(' · ');
    nameEl.textContent = setlist.name;
    dateEl.textContent = fmtDate(setlist.service_date);
    // The pill, unless the setlist is already called that (the demo's "This Sunday").
    sundayEl.hidden = setlist.service_date !== nextSundayUtc() || [t('chThisSunday'), 'This Sunday'].includes(setlist.name);
    if (presentBtn) presentBtn.disabled = !setlist.items.length;

    clear(list);
    if (!setlist.items.length) {
      list.append(h('li', { class: 'ch-empty' }, icon('library', 'icon ch-empty-ic'), h('strong', {}, t('chEmptyTitle')), h('span', { class: 'muted' }, t('chEmptySub'))));
    }
    setlist.items.forEach((item, i) => list.append(row(item, i, counts.get(item.id) || 0)));

    renderStrip();
    showStyle();
  }

  function renderStrip() {
    clear(strip);
    let n = 0;
    const style = setlist.style;
    (slides?.items || []).forEach((item, i) => {
      if (!item.slides.length) return;
      strip.append(h('div', { class: 'ch-group' },
        h('div', { class: 'ch-group-head' }, h('span', { class: 'ch-num' }, num(i + 1)), item.title || t(KIND_LABEL[item.kind])),
        creditLine(item.credit, 'ch-credit'),
        h('div', { class: 'ch-thumbs' }, item.slides.map((s) => slideThumb(s, ++n, {
          kind: item.kind, caption: item.kind === 'song' ? sectionName(s.label) : t(KIND_LABEL[item.kind]),
          style: item.kind === 'blank' ? null : style,
        })))));
    });
    stripCount.textContent = n ? num(n) : '';
  }

  const addBar = can('setlist.edit') ? h('div', { class: 'ch-addbar' },
    h('button', { type: 'button', class: 'ch-add', onclick: safely(() => pickSong(org, (s) => safely(() => add({ kind: 'song', song_id: s.id, script: s.script }, s.title))())) }, icon('play', 'icon ch-add-ic'), t('chAddSong')),
    h('button', { type: 'button', class: 'ch-add', onclick: () => pickScripture((ref) => safely(() => add({ kind: 'scripture', usfm_ref: ref }))()) }, icon('library', 'icon ch-add-ic'), t('chAddScripture')),
    h('button', { type: 'button', class: 'ch-add', onclick: () => addTextSlide((text) => safely(() => add({ kind: 'text', text }))()) }, icon('queue', 'icon ch-add-ic'), t('chAddText')),
    h('button', { type: 'button', class: 'ch-add', onclick: safely(() => add({ kind: 'blank' }, t('chKindBlank'))) }, icon('nowplaying', 'icon ch-add-ic'), t('chAddBlank')),
    can('song.edit') ? h('button', { type: 'button', class: 'ch-add ch-add-strong', onclick: () => pasteLyrics(org, (song) => add({ kind: 'song', song_id: song.id }, song.title)) }, icon('plus', 'icon ch-add-ic'), t('chPasteLyrics')) : null)
    : h('p', { class: 'dim small ch-readonly' }, t('chReadOnly'));

  const editBtn = can('setlist.edit') ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: safely(async () => {
    const saved = await formDialog({
      title: t('chEdit'),
      fields: setlistFields(setlist.name, setlist.service_date),
      onSubmit: (v) => api.patch(orgUrl(org.id, `/setlists/${enc(setlist.id)}`), { name: v.name, service_date: v.service_date || null }),
    });
    if (!saved) return;
    setlist = await api.get(orgUrl(org.id, `/setlists/${enc(setlist.id)}`));
    await refresh();
  }) }, t('chEdit')) : null;

  // The order of service for the band: copied as text for a chat, or printed. Titles only.
  const copyOrder = async () => {
    const text = orderText(setlist, { church: org.name, date: fmtDate(setlist.service_date) });
    try {
      await navigator.clipboard.writeText(text);
      toast(t('chCopiedOrder'));
    } catch {
      const area = h('textarea', { class: 'ch-order-text', readonly: true, rows: String(Math.min(16, text.split('\n').length + 1)), 'aria-label': t('chCopyOrderTitle') });
      area.value = text;
      openDialog({ title: t('chCopyOrderTitle'), body: [h('p', { class: 'muted small' }, t('chCopyOrderHelp')), area] });
      area.select();
    }
  };
  let printDone = null;
  const printOrder = () => {
    document.querySelector('body > .ch-print')?.remove();
    if (printDone) window.removeEventListener('afterprint', printDone); // a print the browser never reported back
    const sheet = h('section', { class: 'ch-print' },
      h('h1', {}, setlist.name),
      h('p', { class: 'ch-print-sub' }, [org.name, fmtDate(setlist.service_date)].filter(Boolean).join(' · ')),
      h('ol', {}, orderRows(setlist).map((r) => h('li', {}, h('span', { class: 'ch-print-title' }, r.title), r.detail ? h('span', { class: 'ch-print-detail' }, r.detail) : null))));
    const done = () => { sheet.remove(); document.body.classList.remove('ch-printing'); printDone = null; };
    printDone = done;
    window.addEventListener('afterprint', done, { once: true });
    document.body.append(sheet);
    document.body.classList.add('ch-printing');
    window.print();
  };
  const shareBtns = h('div', { class: 'ch-card-btns' },
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', title: t('chCopyOrderHint'), onclick: safely(copyOrder) }, t('chCopyOrder')),
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm', title: t('chPrintOrderHint'), onclick: printOrder }, t('chPrintOrder')),
    editBtn);

  const setlistCard = h('section', { class: 'ch-card' },
    h('div', { class: 'ch-card-head' },
      h('div', {}, h('h2', {}, t('chSetlistTitle')), h('p', { class: 'muted small' }, can('setlist.edit') ? t('chSetlistSub') : '')),
      shareBtns),
    list, addBar);
  const slidesCard = can('projection.run') ? h('section', { class: 'ch-card' },
    h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chSlidesTitle'), ' ', stripCount), h('p', { class: 'muted small' }, t('chSlidesSub')))),
    styleRow,
    strip) : null;

  el.append(h('div', { class: 'church' }, rolePreview(org, app), header, setlistCard, slidesCard, setlistsCard({ org, setlists, current: setlist.id, app }), ...churchCards(org, app)));
  await refresh();
}

const setlistFields = (name, date) => [
  { name: 'name', label: t('chSetlistName'), value: name, max: 100, required: true },
  { name: 'service_date', label: t('chServiceDate'), type: 'date', value: date || '' },
];

/** Every church the user belongs to, when there are several. */
function churchSwitcher(orgs, org, onChurchChange) {
  if (orgs.length < 2) return null;
  return h('select', { class: 'ch-switch', 'aria-label': t('navChurch'), onchange: (e) => onChurchChange(e.target.value) },
    orgs.map((o) => h('option', { value: o.id, selected: o.id === org.id }, o.name)));
}

/** The cards under a church's setlists. */
const churchCards = (org, app) => [songsCard(org), hymnalCard(org, app), membersCard(org, app), settingsCard(org, app), activityCard(org)].filter(Boolean);

/** The church's other setlists, with "New setlist" for leaders. */
function setlistsCard({ org, setlists, current }) {
  const can = (p) => org.permissions.includes(p);
  const newBtn = can('setlist.edit') ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: safely(async () => {
    const s = await formDialog({
      title: t('chNewSetlist'),
      submitLabel: t('chNewSetlist'),
      fields: setlistFields('', nextSundayUtc()),
      onSubmit: (v) => api.post(orgUrl(org.id, '/setlists'), { name: v.name, service_date: v.service_date || null }),
    });
    if (!s) return;
    location.hash = `#/setlist/${enc(s.id)}?org=${enc(org.id)}`;
  }) }, icon('plus'), t('chNewSetlist')) : null;
  const rows = setlists.map((s) => h('li', { class: `ch-setlist${s.id === current ? ' current' : ''}` },
    h('a', { href: `#/setlist/${enc(s.id)}?org=${enc(org.id)}`, 'aria-current': s.id === current ? 'page' : null },
      h('span', { class: 'ch-row-title' }, s.name),
      h('span', { class: 'ch-row-sub' }, [fmtDate(s.service_date), plural('chItems', s.item_count)].filter(Boolean).join(' · '))),
    can('setlist.edit') && s.id !== current ? h('button', { type: 'button', class: 'icon-btn ch-del', 'aria-label': t('chDelete'), title: t('chDelete'), onclick: safely(async (e) => {
      if (!confirm(t('chDeleteConfirm', { name: s.name }))) return;
      await api.del(orgUrl(org.id, `/setlists/${enc(s.id)}`));
      e.target.closest('li')?.remove();
    }) }, icon('close')) : null));
  return h('section', { class: 'ch-card' },
    h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chSetlists'))), newBtn),
    rows.length ? h('ul', { class: 'ch-setlists' }, rows) : h('p', { class: 'dim small' }, t('chNoSetlists')));
}

/** No church yet: say what churches are for, and offer to create one (not for the shared demos). */
function noChurch(el, app) {
  const body = [h('h1', { class: 'page-title' }, t('chNoChurchTitle')), h('p', { class: 'muted' }, t('chNoChurchSub'))];
  if (app.me?.is_demo) {
    body.push(h('p', { class: 'dim' }, t('chDemoNoChurch')));
  } else {
    const name = h('input', { class: 'ch-input', type: 'text', name: 'name', maxlength: '80', required: true, placeholder: t('chChurchNamePh') });
    const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-sm' }, t('chCreate'));
    const form = h('form', { class: 'ch-form ch-create' }, field(t('chChurchName'), name), h('div', {}, submit));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      safely(async () => {
        if (!name.value.trim()) return;
        const org = await api.post('/api/orgs', { name: name.value.trim(), language: getSongLang() });
        rememberChurch(org.id);
        showChurchNav(true);
        await app.refresh();
      })({ currentTarget: submit });
    });
    body.push(form);
  }
  el.append(h('section', { class: 'ch-card ch-nochurch' }, body));
}

/** The setlist the dashboard opens on: the next service on or after today, else the latest. */
function upcoming(setlists) {
  const today = new Date().toISOString().slice(0, 10);
  const dated = setlists.filter((s) => s.service_date && s.service_date >= today).sort((a, b) => a.service_date.localeCompare(b.service_date));
  return dated[0] || setlists[0] || null;
}

// ---------------------------------------------------------------- members and invites

const ROLES = ['admin', 'leader', 'operator', 'member'];
const roleSelect = (value, label) => h('select', { class: 'ch-switch', 'aria-label': label },
  ROLES.map((r) => h('option', { value: r, selected: r === value }, t(`chRole_${r}`))));
const fmtDay = (ms) => { try { return new Intl.DateTimeFormat(UI_LOCALE, { day: 'numeric', month: 'long' }).format(new Date(ms)); } catch { return ''; } };

/** The church demo's "Viewing as" picker (spec 5.7). The server enforces the role picked here. */
function rolePreview(org, app) {
  if (!org.can_preview_roles) return null;
  const sel = roleSelect(org.role, t('chViewingAs'));
  sel.addEventListener('change', safely(async () => {
    await api.put(orgUrl(org.id, '/demo-role'), { role: sel.value });
    forgetSyncTargets(); // the Sync lyrics button follows the role being previewed
    await app.refresh();
  }, { onError: () => { sel.value = org.role; } }));
  return h('div', { class: 'ch-preview' },
    h('label', { class: 'ch-preview-label' }, h('strong', {}, t('chViewingAs')), sel),
    h('span', { class: 'dim small' }, t('chViewingAsHelp')));
}

/** An invite link, shown this once (only its hash is kept on the server). */
function madeInvite(path) {
  const url = new URL(path, location.origin).href;
  const input = h('input', { class: 'ch-input', type: 'text', readonly: true, value: url, 'aria-label': t('chInvites') });
  input.addEventListener('focus', () => input.select());
  const copy = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, t('chCopy'));
  copy.addEventListener('click', safely(async () => {
    await navigator.clipboard.writeText(url);
    toast(t('chCopied'));
  }));
  return h('div', { class: 'ch-invite-made', role: 'status' }, h('p', { class: 'small' }, t('chInviteShowOnce')), h('div', { class: 'ch-invite-copy' }, input, copy));
}

/**
 * The numbered hymnal this church projects from (spec 5.8). Shown only once a
 * hymnal with recorded permission exists; admins pick it, others see it.
 */
function hymnalCard(org, app) {
  const card = h('section', { class: 'ch-card', hidden: true });
  (async () => {
    const hymnals = await api.get(orgUrl(org.id, '/hymnals'));
    if (!hymnals.length) return;
    const body = [h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chHymnal')), h('p', { class: 'muted small' }, t('chHymnalSub'))))];
    if (org.permissions.includes('org.edit')) {
      const sel = h('select', { class: 'ch-input', 'aria-label': t('chHymnal') },
        h('option', { value: '' }, t('chHymnalNone')),
        hymnals.map((x) => h('option', { value: x.id, selected: org.hymnal?.id === x.id }, x.name)));
      sel.addEventListener('change', safely(async () => {
        await api.patch(orgUrl(org.id, ''), { hymnal_id: sel.value || null });
        toast(t('chHymnalSaved'));
        await app.refresh();
      }));
      body.push(sel);
    } else {
      body.push(h('p', { class: 'small' }, org.hymnal?.name || t('chHymnalNone')));
    }
    card.append(...body);
    card.hidden = false;
  })().catch((err) => toast(errorText(err), { error: true }));
  return card;
}

/** Members (everyone sees names and roles), role changes and invites for admins, and "Leave". */
function membersCard(org, app) {
  const manage = org.permissions.includes('members.manage');
  const demo = isChurchDemo(app);
  const list = h('ul', { class: 'ch-setlists ch-members' });
  const invites = h('div', { class: 'ch-invites' });

  async function loadMembers() {
    const members = await api.get(orgUrl(org.id, '/members'));
    clear(list);
    for (const m of members) {
      let control = h('span', { class: 'ch-pill' }, t(`chRole_${m.role}`));
      let remove = null;
      if (manage && m.id != null) {
        const sel = roleSelect(m.role, `${t('chInviteRole')}: ${m.display_name}`);
        sel.addEventListener('change', safely(async () => {
          try {
            await api.patch(orgUrl(org.id, `/members/${m.id}`), { role: sel.value });
            toast(t('chRoleUpdated'));
          } finally {
            // Back to what the server has (e.g. after "last admin"); your own change can alter what you may do.
            if (m.is_me) forgetSyncTargets();
            await (m.is_me ? app.refresh() : loadMembers());
          }
        }));
        control = sel;
        if (!m.is_me) {
          remove = h('button', { type: 'button', class: 'icon-btn ch-del', 'aria-label': `${t('chRemoveMember')}: ${m.display_name}`, title: t('chRemoveMember') }, icon('close'));
          remove.addEventListener('click', safely(async () => {
            if (!confirm(t('chRemoveMemberConfirm', { name: m.display_name }))) return;
            await api.del(orgUrl(org.id, `/members/${m.id}`));
            toast(t('chMemberRemoved', { name: m.display_name }));
            await loadMembers();
          }));
        }
      }
      list.append(h('li', { class: 'ch-setlist ch-member' },
        h('span', { class: 'ch-row-title' }, m.display_name, m.is_me ? h('span', { class: 'dim' }, ' ', t('chYou')) : null),
        control, remove));
    }
  }

  async function loadInvites(made = null) {
    clear(invites);
    invites.append(h('h3', { class: 'ch-modal-h' }, t('chInvites')), h('p', { class: 'muted small' }, t('chInvitesSub')));
    if (made) invites.append(madeInvite(made.path));
    const role = roleSelect('member', t('chInviteRole'));
    const create = h('button', { type: 'button', class: 'btn btn-ghost btn-sm' }, icon('plus'), t('chCreateInvite'));
    create.addEventListener('click', safely(async () => loadInvites(await api.post(orgUrl(org.id, '/invites'), { role: role.value }))));
    invites.append(h('div', { class: 'ch-invite-new' }, h('label', { class: 'ch-preview-label' }, t('chInviteRole'), role), create));
    const open = await api.get(orgUrl(org.id, '/invites'));
    if (!open.length) { invites.append(h('p', { class: 'dim small' }, t('chNoInvites'))); return; }
    invites.append(h('ul', { class: 'ch-setlists' }, open.map((x) => {
      const revoke = h('button', { type: 'button', class: 'btn btn-ghost btn-sm' }, t('chRevoke'));
      revoke.addEventListener('click', safely(async () => {
        await api.del(orgUrl(org.id, `/invites/${enc(x.id)}`));
        toast(t('chRevoked'));
        await loadInvites();
      }));
      return h('li', { class: 'ch-setlist ch-member' },
        h('span', { class: 'ch-row-main' }, h('span', { class: 'ch-row-title' }, t(`chRole_${x.role}`)),
          h('span', { class: 'ch-row-sub' }, t('chInviteUses', { uses: num(x.uses), max: num(x.max_uses), date: fmtDay(x.expires_at) }))),
        revoke);
    })));
  }

  const leave = demo ? null : h('button', { type: 'button', class: 'btn btn-ghost btn-sm' }, t('chLeave'));
  leave?.addEventListener('click', safely(async () => {
    if (!confirm(t('chLeaveConfirm', { name: org.name }))) return;
    await api.del(orgUrl(org.id, '/members/me'));
    forgetSyncTargets();
    toast(t('chLeft', { name: org.name }));
    await app.refresh();
  }));

  const card = h('section', { class: 'ch-card' },
    h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chMembers')), h('p', { class: 'muted small' }, t('chMembersSub'))), leave),
    list,
    manage ? invites : demo ? h('p', { class: 'dim small ch-readonly' }, t('chInvitesDemo')) : null);
  loadMembers().catch((err) => toast(errorText(err), { error: true }));
  if (manage) loadInvites().catch((err) => toast(errorText(err), { error: true }));
  return card;
}

/** #/join/<token>: accept an invite link (spec 5.3). */
export async function join(el, params, app) {
  const body = [h('h1', { class: 'page-title' }, t('chJoinTitle')), h('p', { class: 'muted' }, t('chJoinSub'))];
  if (app.me?.is_demo) {
    body.push(h('p', { class: 'dim' }, t('chJoinDemo')));
  } else {
    const accept = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, t('chJoinBtn'));
    accept.addEventListener('click', safely(async () => {
      if (accept.disabled) return;
      accept.disabled = true; // one request, however many clicks
      let joined;
      try {
        joined = await api.post('/api/invites/redeem', { token: params.id || '' });
      } finally {
        accept.disabled = false;
      }
      forgetSyncTargets();
      rememberChurch(joined.org_id);
      showChurchNav(true);
      toast(t('chJoined', { name: joined.name }));
      // Replace this history entry, so the link's token doesn't stay in Back.
      location.replace('#/church');
    }));
    body.push(h('div', {}, accept));
  }
  el.append(h('section', { class: 'ch-card ch-nochurch' }, body));
}

// ---------------------------------------------------------------- views

/** #/church: the church dashboard. */
export async function church(el, params, app) {
  const { orgs, org, setlists } = await loadChurch(app, params.org);
  if (!org) return noChurch(el, app);
  const onChurchChange = (id) => { rememberChurch(id); app.refresh(); };
  const s = upcoming(setlists);
  if (!s) {
    el.append(h('div', { class: 'church' }, rolePreview(org, app),
      h('header', { class: 'ch-head' }, h('div', { class: 'ch-badge' }, icon('library')),
        h('div', { class: 'ch-head-text' }, h('div', { class: 'ch-eyebrow' }, t(`chRole_${org.role}`), churchSwitcher(orgs, org, onChurchChange)), h('h1', { class: 'ch-name' }, org.name))),
      setlistsCard({ org, setlists, current: null }), ...churchCards(org, app)));
    return;
  }
  await renderEditor(el, { org, orgs, setlistId: s.id, setlists, app, onChurchChange });
}

/** #/setlist/<id>?org=<orgId>: one setlist. */
export async function setlist(el, params, app) {
  const { orgs, org, setlists } = await loadChurch(app, params.org);
  if (!org) return noChurch(el, app);
  if (!setlists.some((s) => s.id === params.id)) throw Object.assign(new Error(t('pageNotFound')), { status: 404 });
  const onChurchChange = (id) => { rememberChurch(id); location.hash = '#/church'; };
  await renderEditor(el, { org, orgs, setlistId: params.id, setlists, app, onChurchChange });
}
