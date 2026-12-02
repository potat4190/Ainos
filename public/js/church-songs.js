// A church's songs (spec 4.1, 4.2, 5.6): the list at #/church-songs and one
// song at #/church-song/<id>, where leaders and admins edit its details, words
// and arrangements. The server checks the role again on every request.
import { h, icon, clear, toast, formDialog, safely } from './ui.js';
import { api } from './api.js';
import { t, sectionName, langDisplayName, SONG_LANGUAGES } from './i18n.js';
import { SECTION_ORDER } from './lyrics-parse.js';
import { num, plural, enc, orgUrl, openDialog, field, foldTitle, slideThumb, previewSlides, pasteLyrics, loadChurch, songHref, arrangementName } from './church-ui.js';
import { openLyricsEditor } from './song-lyrics.js';
import { parseHymnNumber } from './hymn-number.js';
import { presentSong } from './present-song.js';
import { getScript } from './hymnbook.js';
import { hymnAttribution } from './hymn-attribution.js';

const SHOWN = 100; // rows drawn at once; the search narrows the rest
const byLabel = (a, b) => SECTION_ORDER.indexOf(a.label) - SECTION_ORDER.indexOf(b.label);
const songsHref = (orgId) => `#/church-songs?org=${enc(orgId)}`;
const back = (href, label) => h('a', { class: 'ch-back', href }, icon('chevron-left'), label);

/** What a song is in this church: its own, or a catalog song it has changed. */
function tagsOf(s) {
  const tags = s.org_song ? ['chTagOwn'] : [s.own_lyrics ? 'chTagWords' : null, s.own_order ? 'chTagOrder' : null].filter(Boolean);
  return tags.map((k) => h('span', { class: 'ch-tag' }, t(k)));
}

// ---------------------------------------------------------------- the list

/** #/church-songs?org=<orgId> */
export async function churchSongs(el, params, app) {
  const { org } = await loadChurch(app, params.org);
  if (!org) { location.replace('#/church'); return; }
  const songs = (await api.get(orgUrl(org.id, '/songs'))).map((s) => ({ ...s, key: foldTitle(`${s.title} ${s.artist}`) }));
  const numbered = songs.some((s) => s.hymn_number);
  const FILTERS = { all: () => true, own: (s) => s.org_song, changed: (s) => !s.org_song && (s.own_lyrics || s.own_order) };
  let filter = 'all';

  const ph = t(numbered ? 'chSearchSongsOrHymn' : 'chSearchSongs');
  const find = h('input', { class: 'ch-input', type: 'search', placeholder: ph, 'aria-label': ph, autocomplete: 'off', spellcheck: 'false' });
  const note = h('p', { class: 'dim small ch-pick-note', role: 'status' });
  const list = h('ul', { class: 'ch-setlists' });
  const chips = h('div', { class: 'chips', role: 'group', 'aria-label': t('chSongsFilter') });

  const renderChips = () => clear(chips).append(...Object.keys(FILTERS).map((k) => h('button', {
    type: 'button', class: `chip${k === filter ? ' active' : ''}`, 'aria-pressed': String(k === filter), 'data-filter': k,
    onclick: () => { filter = k; renderChips(); render(); chips.querySelector(`[data-filter="${k}"]`)?.focus(); },
  }, t(`chSongsFilter_${k}`), ' ', h('span', { class: 'ch-count' }, num(songs.filter(FILTERS[k]).length)))));
  const render = () => {
    const q = foldTitle(find.value);
    const n = numbered ? parseHymnNumber(find.value.trim()) : null;
    const pool = songs.filter(FILTERS[filter]);
    const hymn = n ? pool.filter((s) => s.hymn_number === n) : [];
    const shown = [...hymn, ...pool.filter((s) => !hymn.includes(s) && (!q || s.key.includes(q)))];
    clear(list).append(...shown.slice(0, SHOWN).map((s) => h('li', { class: 'ch-setlist ch-song' },
      h('a', { href: songHref(org.id, s.id) },
        h('span', { class: 'ch-row-title', lang: s.language }, s.title),
        h('span', { class: 'ch-row-sub' }, [s.hymn_number ? t('chHymnNumber', { n: num(s.hymn_number) }) : '', s.artist, s.ccli_number ? t('chCcliNo', { n: s.ccli_number }) : ''].filter(Boolean).join(' · '))),
      tagsOf(s))));
    note.textContent = !shown.length ? t(songs.some(FILTERS[filter]) ? 'chNoSongs' : `chSongsNone_${filter}`) : shown.length > SHOWN ? t('hbShowing', { shown: SHOWN, total: num(shown.length) }) : '';
  };
  find.addEventListener('input', render);
  renderChips();
  render();

  const add = org.permissions.includes('song.edit')
    ? h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: () => pasteLyrics(org, (song) => {
      toast(t('chSongAdded', { title: song.title }));
      location.hash = songHref(org.id, song.id);
    }, { submitLabel: t('chAddSong') }) }, icon('plus'), t('chAddSong')) : null;
  el.append(h('div', { class: 'church' },
    h('header', { class: 'ch-songs-head' }, back('#/church', org.name),
      h('div', { class: 'ch-songs-title' }, h('div', {}, h('h1', { class: 'ch-name' }, t('chSongsTitle')), h('p', { class: 'muted small' }, t('chSongsSub'))), add)),
    h('section', { class: 'ch-card ch-songs' }, find, chips, note, list)));
}

// ---------------------------------------------------------------- one song

/** The words as slides use them: the song's language, the church's own section over the shared one. */
function sungSections(song) {
  const lang = song.sections.some((s) => s.language === song.language) ? song.language : song.sections[0]?.language;
  const by = new Map();
  for (const s of song.sections.filter((x) => x.language === lang)) if (!by.has(s.label) || s.own) by.set(s.label, s);
  return { lang, sections: [...by.values()].sort(byLabel) };
}

/** The order slides use when a setlist item picks none (as songSlides in server/church-songs.js). */
function usualOrder(song, sections) {
  const a = song.arrangements;
  const arr = a.find((x) => x.fixed) || a.find((x) => !x.own && x.name === 'Recording') || a.find((x) => !x.own) || a[0];
  const known = new Set(sections.map((s) => s.label));
  const order = (arr?.section_order || []).filter((l) => known.has(l));
  return { arr, order: order.length ? order : sections.map((s) => s.label) };
}

/** #/church-song/<id>?org=<orgId> */
export async function churchSong(el, params, app) {
  const { org } = await loadChurch(app, params.org);
  if (!org) { location.replace('#/church'); return; }
  const song = await api.get(orgUrl(org.id, `/songs/${enc(params.id || '')}`));
  const url = (rest = '') => orgUrl(org.id, `/songs/${enc(song.id)}${rest}`);
  const can = org.permissions.includes('song.edit');
  const { lang, sections } = sungSections(song);
  const usual = usualOrder(song, sections);
  // The song may be open in the lyrics panel: it is read again after a change.
  const changed = () => { app.songDetails?.delete(song.id); app.lyrics = null; return app.refresh(); };
  const button = (label, onClick, cls = 'btn-ghost') => h('button', { type: 'button', class: `btn ${cls} btn-sm`, onclick: safely(onClick) }, label);

  // Nepali words show in the script the reader picked in the hymnbook.
  const present = (arrangement = null) => presentSong(org.id, song.id, { arrangement, script: lang === 'ne' ? getScript() : null });
  const canPresent = org.permissions.includes('projection.run') && sections.length > 0;

  const actions = [];
  if (canPresent) actions.push(h('button', { type: 'button', class: 'btn btn-primary btn-sm', onclick: safely(() => present()) }, icon('play'), t('chPresent')));
  if (can && song.can_edit_song) actions.push(button(t('chEdit'), () => editDetails(song, url, changed)));
  if (can && song.can_edit_lyrics) {
    actions.push(button(t('chEditWords'), () => openLyricsEditor({
      song: { id: song.id, title: song.title, language: lang || song.language },
      // As GET /api/songs/:id gives it, which the editor reads.
      detail: { sections: song.sections.map((s) => ({ ...s, org_id: s.own ? org.id : null })), arrangements: song.arrangements.map((a) => ({ ...a, org_id: a.own ? org.id : null })) },
      churches: [{ orgId: org.id, name: org.name }], onSaved: changed,
    })));
    if (!song.org_song && song.sections.some((s) => s.own && s.language === lang)) {
      actions.push(button(t('chSharedWords'), async () => {
        if (!confirm(t('chSharedWordsAsk', { title: song.title }))) return;
        const r = await api.del(url(`/lyrics?language=${enc(lang)}`));
        toast(t(r.timings_removed ? 'lyricsSavedResync' : 'chSharedWordsDone'));
        await changed();
      }));
    }
  }
  if (can && song.can_edit_song) actions.push(button(t('chDeleteSong'), async () => {
    if (!confirm(song.uses ? plural('chDeleteSongUsed', song.uses).replace('{title}', song.title) : t('chDeleteSongAsk', { title: song.title }))) return;
    await api.del(url());
    toast(t('chSongDeleted', { title: song.title }));
    app.songDetails?.delete(song.id);
    location.hash = songsHref(org.id);
  }, 'btn-danger'));

  const facts = [song.artist, langDisplayName(song.language), song.hymnal ? `${song.hymnal.name} ${num(song.hymnal.number)}` : '', song.ccli_number ? t('chCcliNo', { n: song.ccli_number }) : '', plural('chInSetlists', song.uses)].filter(Boolean);
  const words = sections.length
    ? h('div', { class: 'ch-words', lang }, sections.map((s) => h('section', {},
      h('h3', {}, sectionName(s.label), s.own && !song.org_song ? h('span', { class: 'ch-tag' }, t('chTagWords')) : null),
      s.lines.map((l) => h('p', {}, l)))))
    : h('p', { class: 'dim small' }, t('chNoWords'));
  const locked = !song.can_edit_lyrics ? h('p', { class: 'dim small' }, t('chHymnalWords', { name: song.hymnal?.name || '' })) : null;
  const slides = previewSlides({ sections, arrangement: usual.order });

  el.append(h('div', { class: 'church' },
    h('header', { class: 'ch-songs-head' }, back(songsHref(org.id), t('chSongsTitle')),
      h('div', { class: 'ch-songs-title' },
        h('div', {}, h('h1', { class: 'ch-name', lang: song.language }, song.title), h('p', { class: 'muted small' }, facts.join(' · ')), h('div', { class: 'ch-tags' }, tagsOf({ ...song, own_lyrics: song.sections.some((s) => s.own), own_order: song.arrangements.some((a) => a.own) }))),
        h('div', { class: 'ch-song-actions' }, actions))),
    h('section', { class: 'ch-card' }, h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chWords')), locked)), words),
    arrangementsCard({ song, sections, usual: usual.arr, can, url, changed, present: canPresent ? present : null }),
    slides.length ? h('section', { class: 'ch-card' },
      h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chSlidesTitle'), ' ', h('span', { class: 'ch-count' }, num(slides.length))), h('p', { class: 'muted small' }, t('chSlidesUsual')))),
      h('div', { class: 'ch-thumbs', lang }, slides.map((s, i) => slideThumb(s, i + 1, { caption: sectionName(s.label) })))) : null,
    // Its credits (a hymn's book and number, writer, translator, rights): only what is known.
    hymnAttribution(song.attribution, { language: song.language })));
}

async function editDetails(song, url, changed) {
  const saved = await formDialog({
    title: t('chEdit'),
    fields: [
      { name: 'title', label: t('chSongTitle'), value: song.title, max: 120, required: true },
      { name: 'artist', label: t('chArtist'), value: song.artist, max: 120 },
      { name: 'ccli_number', label: t('chCcli'), value: song.ccli_number || '', max: 10 },
      { name: 'language', label: t('chSongLanguage'), type: 'select', value: song.language, options: SONG_LANGUAGES.map((l) => [l.code, l.label]), help: t('chSongLanguageHelp') },
    ],
    onSubmit: (v) => api.patch(url(), v),
  });
  if (!saved) return;
  toast(t('chSongSaved'));
  await changed();
}

// ---------------------------------------------------------------- arrangements

const orderText = (order) => order.map(sectionName).join(' · ');

function arrangementsCard({ song, sections, usual, can, url, changed, present }) {
  const rows = song.arrangements.map((a) => {
    const play = present ? h('button', { type: 'button', class: 'icon-btn', 'aria-label': `${t('chPresent')}: ${arrangementName(a)}`, title: t('chPresent'), onclick: safely(() => present(a.id)) }, icon('play')) : null;
    const actions = can && a.own ? [
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-label': `${t('chArrEdit')}: ${arrangementName(a)}`, onclick: () => editArrangement({ sections, arrangement: a, url, changed }) }, t('chArrEdit')),
      a.fixed ? null : h('button', { type: 'button', class: 'icon-btn ch-del', 'aria-label': `${t('chArrDelete')}: ${a.name}`, title: t('chArrDelete'), onclick: safely(async () => {
        if (!confirm(t('chArrDeleteAsk', { name: a.name }))) return;
        await api.del(url(`/arrangements/${enc(a.id)}`));
        toast(t('chArrDeleted', { name: a.name }));
        await changed();
      }) }, icon('close')),
    ] : [];
    return h('li', { class: 'ch-setlist ch-member' },
      h('span', { class: 'ch-row-main' },
        h('span', { class: 'ch-row-title' }, arrangementName(a), a.id === usual?.id ? h('span', { class: 'ch-pill' }, t('chArrUsual')) : null),
        h('span', { class: 'ch-arr-order' }, orderText(a.section_order))),
      play, actions);
  });
  const add = can && sections.length ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => editArrangement({ sections, arrangement: null, start: usual?.section_order, url, changed }) }, icon('plus'), t('chArrNew')) : null;
  return h('section', { class: 'ch-card' },
    h('div', { class: 'ch-card-head' }, h('div', {}, h('h2', {}, t('chArrangements')), h('p', { class: 'muted small' }, t('chArrangementsSub'))), add),
    rows.length ? h('ul', { class: 'ch-setlists' }, rows) : h('p', { class: 'dim small' }, t('chArrNone')));
}

/** Make or change an arrangement: the sections in the order they are sung. */
function editArrangement({ sections, arrangement, start, url, changed }) {
  const known = new Set(sections.map((s) => s.label));
  let order = [...(arrangement?.section_order ?? start ?? sections.map((s) => s.label))].filter((l) => known.has(l));
  const name = h('input', { class: 'ch-input', type: 'text', maxlength: '40', value: arrangement && !arrangement.fixed ? arrangement.name : '', placeholder: t('chArrNamePh') });
  const list = h('ol', { class: 'ch-arr-list' });
  const count = h('span', { class: 'ch-count' });
  const save = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, t('save'));

  const render = (focus) => {
    clear(list);
    order.forEach((label, i) => {
      const go = (j, btn) => { const [x] = order.splice(i, 1); order.splice(j, 0, x); render({ i: j, btn }); };
      const b = (key, btn, disabled, onclick, ic) => h('button', { type: 'button', class: `icon-btn ch-${btn}`, 'data-btn': btn, 'aria-label': `${t(key)}: ${sectionName(label)}`, title: t(key), disabled, onclick }, icon(ic));
      list.append(h('li', { class: `ch-sec sec-${label[0]}` },
        h('span', { class: 'ch-sec-label' }, sectionName(label)),
        h('span', { class: 'ch-sec-first' }, sections.find((s) => s.label === label)?.lines[0] || ''),
        b('chMoveUp', 'up', i === 0, () => go(i - 1, 'up'), 'chevron-left'),
        b('chMoveDown', 'down', i === order.length - 1, () => go(i + 1, 'down'), 'chevron-left'),
        b('chRemove', 'del', false, () => { order.splice(i, 1); render({ i: Math.min(i, order.length - 1), btn: 'del' }); }, 'close')));
    });
    if (!order.length) list.append(h('li', { class: 'dim small' }, t('chArrEmpty')));
    count.textContent = num(order.length);
    save.disabled = !order.length;
    if (focus) {
      const li = list.children[focus.i];
      (li?.querySelector(`[data-btn="${focus.btn}"]:not([disabled])`) || li?.querySelector('button:not([disabled])') || addRow.querySelector('button'))?.focus();
    }
  };
  const addRow = h('ul', { class: 'ch-chips' }, sections.map((s) => h('li', {}, h('button', { type: 'button', class: 'ch-chip', 'aria-label': t('chArrAdd', { name: sectionName(s.label) }),
    onclick: () => { order.push(s.label); render(); list.lastElementChild?.scrollIntoView({ block: 'nearest' }); } }, '+ ', sectionName(s.label)))));
  const dlg = openDialog({
    title: arrangement ? arrangementName(arrangement) : t('chArrNew'),
    body: h('div', { class: 'ch-form' },
      arrangement?.fixed ? h('p', { class: 'muted small' }, t('chArrDefaultHelp')) : field(t('chArrName'), name),
      h('div', {}, h('h3', { class: 'ch-modal-h' }, t('chArrOrder'), ' ', count), list),
      h('div', {}, h('h3', { class: 'ch-modal-h' }, t('chArrAddTitle')), addRow)),
    actions: [h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => dlg.close() }, t('cancel')), save],
  });
  save.addEventListener('click', safely(async () => {
    const body = { section_order: order };
    if (!arrangement?.fixed) {
      if (!name.value.trim()) { name.focus(); toast(t('chArrNameNeeded'), { error: true }); return; }
      body.name = name.value.trim();
    }
    if (arrangement) await api.patch(url(`/arrangements/${enc(arrangement.id)}`), body);
    else await api.post(url('/arrangements'), body);
    dlg.close();
    toast(t('chArrSaved'));
    await changed();
  }));
  render();
  if (!arrangement?.fixed) name.focus();
}

/** The dashboard's way in. */
export function songsCard(org) {
  return h('section', { class: 'ch-card' },
    h('div', { class: 'ch-card-head ch-card-link' }, h('div', {}, h('h2', {}, t('chSongsTitle')), h('p', { class: 'muted small' }, t('chSongsSub'))),
      h('a', { class: 'btn btn-ghost btn-sm', href: songsHref(org.id) }, t('chSongsOpen'))));
}
