// Pieces the church pages share: small formatters, the modal dialog, slide
// thumbnails, the lyrics editor and loading a church. Used by church.js (the
// dashboard), church-songs.js and church-admin.js.
import { h, icon, clear, safely } from './ui.js';
import { api } from './api.js';
import { t, UI_LOCALE, sectionName, SONG_LANGUAGES } from './i18n.js';
import { parseLyrics } from './lyrics-parse.js';
import { backgroundLayer } from './present/stage.js';

// "Blessed Assurance", Fanny Crosby, 1873: public domain.
const SAMPLE = `Verse 1
Blessed assurance, Jesus is mine!
O what a foretaste of glory divine!
Heir of salvation, purchase of God,
Born of His Spirit, washed in His blood.

Chorus
This is my story, this is my song,
Praising my Savior all the day long;
This is my story, this is my song,
Praising my Savior all the day long.

Verse 2
Perfect submission, perfect delight,
Visions of rapture now burst on my sight;
Angels descending bring from above
Echoes of mercy, whispers of love.

Chorus`;

export const num = (n) => new Intl.NumberFormat(UI_LOCALE).format(n);
export const plural = (base, n) => t(n === 1 ? `${base}1` : `${base}N`, { n: num(n) });
export const enc = encodeURIComponent;
export const orgUrl = (orgId, rest = '') => `/api/orgs/${enc(orgId)}${rest}`;
/** A song's page in a church (church-songs.js). */
export const songHref = (orgId, songId) => `#/church-song/${enc(songId)}?org=${enc(orgId)}`;
/** An arrangement's name: the one that comes with a church's lyrics, and the recording's, have names of their own. */
export const arrangementName = (a) => (a.own && a.name === 'Default' ? t('chArrDefault') : !a.own && a.name === 'Recording' ? t('chArrRecording') : !a.own && a.name === 'All verses' ? t('chArrAllVerses') : a.name);

/** Lowercase, accents and spaces folded, for matching a typed title. */
export const foldTitle = (s) => String(s ?? '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export function fmtDate(iso) {
  if (!iso) return '';
  try {
    return new Intl.DateTimeFormat(UI_LOCALE, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));
  } catch { return iso; }
}

// The church shown last, so the dashboard opens where the user left it.
const CHURCH_KEY = 'ainos.church';
export const rememberedChurch = () => { try { return localStorage.getItem(CHURCH_KEY); } catch { return null; } };
export const rememberChurch = (id) => { try { localStorage.setItem(CHURCH_KEY, id); } catch { /* storage blocked */ } };

/** A modal <dialog> built with h(); resolves when it closes. */
export function openDialog({ title, body, actions = [], wide = false }) {
  const closeBtn = h('button', { type: 'button', class: 'icon-btn ch-dlg-close', 'aria-label': t('cancel') }, icon('close'));
  const dlg = h('dialog', { class: `ch-dialog${wide ? ' ch-dialog-wide' : ''}` },
    h('div', { class: 'ch-dlg-head' }, h('h2', {}, title), closeBtn),
    h('div', { class: 'ch-dlg-body' }, body),
    actions.length ? h('div', { class: 'dialog-actions' }, actions) : null);
  closeBtn.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  document.body.append(dlg);
  dlg.showModal();
  return dlg;
}

export function field(label, control) {
  return h('label', { class: 'ch-field' }, h('span', { class: 'ch-field-label' }, label), control);
}

/** A 16:9 slide thumbnail; style: the setlist's background (public/js/backgrounds.js). */
export function slideThumb(slide, n, { kind = 'song', caption = '', style = null } = {}) {
  const lines = slide.lines || [];
  const roman = Array.isArray(slide.roman) ? slide.roman : null; // Nepali words with Roman beneath (script "both")
  const chars = lines.join(' ').length + (roman ? roman.join(' ').length : 0);
  const size = chars < 70 ? 'fs-l' : chars < 150 ? 'fs-m' : 'fs-s';
  const bg = style ? backgroundLayer(style, { thumb: true }) : null;
  return h('figure', { class: `ch-slide kind-${kind}` },
    h('div', { class: `ch-screen ${size}${bg?.querySelector('img') ? ' on-photo' : ''}` }, bg,
      lines.length ? h('div', { class: 'st-lines' }, lines.map((l, i) => h('div', {}, l,
        roman?.[i] && roman[i] !== l ? h('span', { class: 'st-roman', lang: 'ne-Latn' }, roman[i]) : null))) : null,
      slide.attribution ? h('div', { class: 'st-sub' }, slide.attribution) : null),
    h('figcaption', {}, h('span', { class: 'ch-slide-label' }, caption), h('span', { class: 'ch-slide-no' }, num(n))));
}

/** Split a section into slides of at most 4 lines, for the preview (the server makes the real ones). */
export function previewSlides({ sections, arrangement }) {
  const byLabel = new Map(sections.map((s) => [s.label, s]));
  const out = [];
  for (const label of arrangement) {
    const s = byLabel.get(label);
    if (!s) continue;
    const n = Math.ceil(s.lines.length / 4) || 1;
    const per = Math.ceil(s.lines.length / n);
    for (let i = 0; i < s.lines.length; i += per) out.push({ label, lines: s.lines.slice(i, i + per) });
  }
  return out;
}

/** Paste lyrics → live preview → save as this church's song → onSaved(song). */
export function pasteLyrics(org, onSaved, { submitLabel = t('chAddToSetlist') } = {}) {
  const title = h('input', { class: 'ch-input', type: 'text', maxlength: '120', placeholder: t('chSongTitlePh') });
  const artist = h('input', { class: 'ch-input', type: 'text', maxlength: '120' });
  const language = h('select', { class: 'ch-input' }, SONG_LANGUAGES.map((l) => h('option', { value: l.code, selected: l.code === org.default_language }, l.label)));
  const ccli = h('input', { class: 'ch-input', type: 'text', inputmode: 'numeric', maxlength: '10', pattern: '[0-9]*' });
  const text = h('textarea', { class: 'ch-input ch-lyrics', rows: '14', spellcheck: 'false', maxlength: '20000', placeholder: t('chLyricsPh') });
  const note = h('p', { class: 'dim small ch-sample-note', hidden: true }, t('chSampleNote'));
  const sectionsEl = h('div', { class: 'ch-sections' });
  const slidesEl = h('div', { class: 'ch-thumbs ch-thumbs-sm' });
  const slideCount = h('span', { class: 'ch-count' });
  const ok = h('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: true }, icon('plus'), submitLabel);
  let parsed = { sections: [], arrangement: [] };

  const update = () => {
    parsed = parseLyrics(text.value);
    ok.disabled = !parsed.sections.length || !title.value.trim();
    clear(sectionsEl);
    clear(slidesEl);
    if (!parsed.sections.length) {
      sectionsEl.append(h('p', { class: 'dim small' }, t('chPasteEmpty')));
      slideCount.textContent = '';
      return;
    }
    for (const s of parsed.sections) {
      sectionsEl.append(h('div', { class: `ch-sec sec-${s.label[0]}` },
        h('span', { class: 'ch-sec-label' }, sectionName(s.label)),
        h('span', { class: 'ch-sec-first' }, s.lines[0]),
        s.needsReview ? h('span', { class: 'ch-tag', title: t('chNeedsReview') }, '?') : null,
        h('span', { class: 'ch-sec-n' }, num(s.lines.length))));
    }
    const slides = previewSlides(parsed);
    slideCount.textContent = num(slides.length);
    slides.forEach((s, i) => slidesEl.append(slideThumb(s, i + 1, { caption: sectionName(s.label) })));
  };
  title.addEventListener('input', update);
  text.addEventListener('input', update);
  const sample = h('button', { type: 'button', class: 'ch-link', onclick: () => {
    if (!title.value.trim()) { title.value = 'Blessed Assurance'; artist.value = 'Fanny Crosby'; }
    text.value = SAMPLE;
    note.hidden = false;
    update();
    text.focus();
  } }, t('chTrySample'));

  const left = h('div', { class: 'ch-paste-left' },
    field(t('chSongTitle'), title), field(t('chArtist'), artist),
    h('div', { class: 'ch-field-pair' }, field(t('chSongLanguage'), language), field(t('chCcli'), ccli)),
    h('div', { class: 'ch-field' }, h('div', { class: 'ch-field-row' }, h('span', { class: 'ch-field-label' }, t('chLyrics')), sample), text),
    note,
    h('ul', { class: 'ch-help small muted' }, ['chHelp1', 'chHelp2', 'chHelp3'].map((k) => h('li', {}, t(k)))));
  const right = h('div', { class: 'ch-paste-right' },
    h('h3', { class: 'ch-modal-h' }, t('chSections')), sectionsEl,
    h('h3', { class: 'ch-modal-h' }, t('chSlidesTitle'), ' ', slideCount), slidesEl);
  const dlg = openDialog({
    title: t('chPasteLyrics'), wide: true,
    body: h('div', { class: 'ch-paste' }, left, right),
    actions: [h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => dlg.close() }, t('cancel')), ok],
  });
  ok.addEventListener('click', safely(async () => {
    const song = await api.post(orgUrl(org.id, '/songs'), { title: title.value.trim(), artist: artist.value.trim() || null, text: text.value, language: language.value, ccli_number: ccli.value.trim() });
    dlg.close();
    await onSaved(song);
  }));
  update();
  title.focus();
}

/** The church to show: the one asked for, else the one last shown, else the first. */
export async function loadChurch(app, wanted) {
  const orgs = await api.get('/api/me/orgs');
  if (!orgs.length) return { orgs };
  const id = [wanted, rememberedChurch()].find((x) => x && orgs.some((o) => o.id === x)) || orgs[0].id;
  rememberChurch(id);
  const [org, setlists] = await Promise.all([api.get(orgUrl(id)), api.get(orgUrl(id, '/setlists'))]);
  return { orgs, org, setlists };
}
