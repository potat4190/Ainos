// Projection (Phase 6): the Present dialog, the this-screen slideshow and the presenter
// view. In presenter view the slides show in a second window (/present.html) kept in sync
// over BroadcastChannel('ainos-present-' + sessionId); nothing goes through the server.
// Automatic mode plays each native track item in its own <audio> element, and each
// tap-synced YouTube item in YouTube's own player, and advances the slides when playback
// crosses each slide's startMs (Phase 4 timings). The YouTube player stays visible (spec
// 6.5): in a corner of the slideshow on this screen, in the presenter's window otherwise.
import { h, icon, toast, clear, fmtTime } from '../ui.js';
import { t, sectionName } from '../i18n.js';
import { api } from '../api.js';
import { renderSlide } from './stage.js';
import { mountYouTube, STATE as YT_STATE } from '../youtube.js';
import { cleanStyle, background, DEFAULT_STYLE } from '../backgrounds.js';
import { bgPicker, bgPreview, styleName, rememberedStyle, rememberStyle } from './bg-picker.js';
import { addLyricsDialog, lyricsItem } from './add-lyrics.js';
import { COUNTDOWN_MINUTES, COUNTDOWN_KEY_MINUTES, newCountdown } from './countdown.js';

const NEXT_KEYS = new Set(['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Spacebar']);
const PREV_KEYS = new Set(['ArrowLeft', 'ArrowUp', 'PageUp']);
const PAUSE_KEYS = new Set(['p', 'P', 'k', 'K', 'MediaPlayPause']);
const BLACK_KEYS = new Set(['b', 'B', '.']); // most clickers' "black screen" button sends B or .
const LYRICS_KEYS = new Set(['l', 'L']);
const SONG_KEYS = new Set(['s', 'S']);
const COUNTDOWN_KEYS = new Set(['c', 'C']);
const HELP_KEYS = new Set(['?']);
// The keys, as the "?" panel lists them: [key caps, what they do]; auto: automatic mode only.
const KEY_ROWS = [
  [['→', '↓', 'Space', 'PgDn'], 'prKeyNext'],
  [['←', '↑', 'PgUp'], 'prKeyPrev'],
  [['Home', 'End'], 'prKeyEnds'],
  [['B', '.'], 'prKeyBlack'],
  [['C'], 'prKeyCountdown'],
  [['L'], 'prKeyLyrics'],
  [['S'], 'prKeySong', 'song'],
  [['P', 'K'], 'prKeyPause', 'auto'],
  [['?'], 'prKeyHelp'],
  [['Esc'], 'prKeyEsc'],
];
const COUNTDOWN_HOLD_MS = 2000; // 0:00 stays this long, then the slides come back
/** A key aimed at a field or a dialog (adding lyrics, the background pop-over's own controls) is not a slide change. */
const typing = (e) => !!e.target?.closest?.('input, textarea, select, [contenteditable="true"], dialog');
const POPUP_FEATURES = 'popup,width=1024,height=576,left=80,top=80';
const MAX_SLIDES = 2000;

let active = null;

const str = (v) => (v == null ? '' : String(v));
/** A hymnal's credit for a projected slide: its text and license, with the license's address (no links on a screen). */
function creditText(credit) {
  if (!credit || typeof credit !== 'object' || !str(credit.text)) return '';
  const url = str(credit.url).replace(/^https:\/\//, '').replace(/\/$/, '');
  const license = str(credit.license) ? (url ? `${str(credit.license)} (${url})` : str(credit.license)) : '';
  return [str(credit.text), license].filter(Boolean).join(' · ');
}
const strLines = (lines) => (Array.isArray(lines) ? lines : typeof lines === 'string' ? lines.split('\n') : []).map(str);
const num = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);

const YT_POLL_MS = 250; // the YouTube player's time is read at about 4 Hz (spec 4.5)

/** Whether automatic mode can play this item: a native track or a YouTube video, with timings. */
export function isAutoItem(item) {
  const playable = (item?.source?.type === 'track' && !!item.source.trackId) || (item?.source?.type === 'youtube' && !!item.source.videoId);
  return item?.kind === 'song' && playable && !!item.hasTimings
    && Array.isArray(item.slides) && item.slides.some((s) => num(s?.startMs) !== undefined);
}

/**
 * The deck (see GET /api/orgs/:orgId/setlists/:id/slides) as one flat list of slides.
 * Each song gets a title slide first. Slides: { id, itemIndex, kind, title, label, lines, startMs?, attribution?, sub?, roman? }
 * (roman: a Nepali song shown in both scripts, each line's Roman form, drawn beneath it)
 */
export function flattenDeck(deck) {
  const items = Array.isArray(deck?.items) ? deck.items : [];
  const out = [];
  items.forEach((item, itemIndex) => {
    const itemId = str(item?.id ?? itemIndex);
    const title = str(item?.title);
    const list = (Array.isArray(item?.slides) ? item.slides : []).filter((s) => s && typeof s === 'object');
    const base = (s, n) => ({ id: `${itemId}:${str(s?.id) || n}`, itemIndex, title });
    if (item?.kind === 'song') {
      // A song from the church's numbered hymnal says so under its title (spec 5.8).
      const hymn = Number(item.hymnNumber) > 0 ? { sub: t('prHymnNumber', { n: Math.floor(Number(item.hymnNumber)) }) } : {};
      // Nepali words shown in both scripts: each line has its Roman line beneath.
      const titleRoman = str(item.titleRoman) ? { roman: [str(item.titleRoman)] } : {};
      // The hymnal's credit (and that Roman letters are Ainos's spelling) at the foot of the title slide.
      const attribution = [creditText(item.credit), item.script === 'roman' || item.script === 'both' ? t('prRomanNote') : ''].filter(Boolean).join(' · ');
      out.push({ id: `${itemId}:title`, itemIndex, kind: 'title', title, label: title, lines: [title], startMs: 0, ...hymn, ...titleRoman, ...(attribution ? { attribution } : {}) });
      list.forEach((s, n) => out.push({ ...base(s, n), kind: 'song', label: sectionName(s.label), lines: strLines(s.lines), startMs: num(s.startMs),
        ...(Array.isArray(s.roman) ? { roman: strLines(s.roman) } : {}) }));
    } else if (item?.kind === 'scripture') {
      list.forEach((s, n) => out.push({ ...base(s, n), kind: 'scripture', label: str(s.label) || title, lines: strLines(s.lines), attribution: str(s.attribution) }));
    } else if (item?.kind === 'text') {
      if (list.length) list.forEach((s, n) => out.push({ ...base(s, n), kind: 'text', label: title, lines: strLines(s.lines) }));
      else if (title) out.push({ id: `${itemId}:0`, itemIndex, title, kind: 'text', label: title, lines: [title] });
    } else if (item?.kind === 'blank') {
      out.push({ id: `${itemId}:blank`, itemIndex, title, kind: 'blank', label: '', lines: [] });
    }
  });
  return out.slice(0, MAX_SLIDES);
}

/**
 * Open the Present dialog for a deck: { title, items: [{ id, kind, title, slides, source, hasTimings }], style? }.
 * style: the setlist's background (else this device's last one); onStyle(style) runs when
 * Start is pressed with a different one (a setlist saves it). onKeepLyrics({ title, text,
 * afterItemIds, liveId, memo }): lyrics added during the presentation may also be kept (the
 * church's songs and the setlist); null when the user may not. onPickSong(): a song or hymn
 * picked (by number too) as a deck item, or null; offered as "Add song" while presenting.
 */
export function openPresentDialog(deck, { onStyle = null, onKeepLyrics = null, onPickSong = null } = {}) {
  if (active) active.end();
  const slides = flattenDeck(deck);
  if (!slides.length) { toast(t('prEmpty')); return; }
  const items = deck.items;
  const songs = items.filter((i) => i?.kind === 'song');
  const untimed = songs.filter((i) => !isAutoItem(i));
  const canAuto = songs.some(isAutoItem);

  const choice = { where: 'screen', mode: 'manual', style: cleanStyle(deck.style || rememberedStyle() || DEFAULT_STYLE) };
  const startStyle = { ...choice.style };
  const cards = [];
  const card = (group, value, ic, title, sub, disabled = false) => {
    const el = h('button', { type: 'button', class: 'pr-card', disabled, onclick: () => { choice[group] = value; sync(); } },
      h('span', { class: 'pr-card-icon' }, icon(ic)),
      h('span', { class: 'pr-card-text' }, h('strong', {}, title), h('span', { class: 'pr-card-sub' }, sub)),
      h('span', { class: 'pr-card-check' }, icon('check')));
    cards.push({ el, group, value });
    return el;
  };
  const autoNote = h('div', { class: 'pr-auto-note' });
  const sync = () => {
    for (const c of cards) {
      const sel = choice[c.group] === c.value;
      c.el.classList.toggle('selected', sel);
      c.el.setAttribute('aria-pressed', String(sel));
    }
    autoNote.hidden = choice.mode !== 'auto' || !untimed.length;
  };
  const songList = (heading, list) => (list.length
    ? h('div', { class: 'pr-note-group' }, h('p', {}, heading), h('ul', { class: 'pr-note-list' }, list.map((i) => h('li', {}, str(i.title)))))
    : null);
  autoNote.append(songList(t('prAutoFallback'), untimed));
  const error = h('p', { class: 'pr-error', role: 'alert', hidden: true });

  // Background: the current one, and the picker behind "Change background".
  const bgCurrent = h('span', { class: 'pr-bg-current' });
  const bgLabel = h('span', { class: 'pr-bg-name' });
  const showBg = () => {
    clear(bgCurrent).append(bgPreview(choice.style));
    bgLabel.textContent = styleName(choice.style);
    // Fetch the full-size photograph now, so the first slide doesn't wait for it.
    const photo = background(choice.style.bg);
    if (photo?.src) new Image().src = photo.src;
  };
  const picker = bgPicker(choice.style, (style) => { choice.style = style; showBg(); });
  picker.el.hidden = true;
  const bgBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-expanded': 'false', onclick: () => {
    picker.el.hidden = !picker.el.hidden;
    bgBtn.setAttribute('aria-expanded', String(!picker.el.hidden));
  } }, t('prBgChange'));
  showBg();

  const titleId = `pr-dlg-title-${Math.random().toString(36).slice(2, 8)}`;
  const startBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm' }, icon('play'), t('prStart'));
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm' }, t('cancel'));
  const dlg = h('dialog', { class: 'pr-dlg', 'aria-labelledby': titleId },
    h('h2', { id: titleId }, t('prTitle'), deck.title ? h('span', { class: 'pr-dlg-sub' }, ` · ${str(deck.title)}`) : null),
    h('div', { class: 'pr-dialog' },
      h('h3', { class: 'pr-group-title' }, t('prWhere')),
      h('div', { class: 'pr-cards' },
        card('where', 'screen', 'computer', t('prThisScreen'), t('prThisScreenSub')),
        card('where', 'presenter', 'devices', t('prPresenterView'), t('prPresenterViewSub'))),
      h('h3', { class: 'pr-group-title' }, t('prMode')),
      h('div', { class: 'pr-cards' },
        card('mode', 'manual', 'next', t('prManual'), t('prManualSub')),
        card('mode', 'auto', 'play', t('prAuto'), canAuto ? t('prAutoSub') : t('prAutoUnavailable'), !canAuto)),
      autoNote,
      h('h3', { class: 'pr-group-title' }, t('prBackground')),
      h('div', { class: 'pr-bg-row' }, bgCurrent, bgLabel, h('span', { class: 'pr-spacer' }), bgBtn),
      picker.el,
      h('p', { class: 'pr-summary' }, t('prSlideCount', { n: slides.length })),
      error),
    h('div', { class: 'dialog-actions' }, cancelBtn, startBtn));
  sync();

  cancelBtn.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => dlg.remove());
  startBtn.addEventListener('click', () => {
    const sessionId = newSessionId();
    const style = { ...choice.style };
    rememberStyle(style);
    if (onStyle && (style.bg !== startStyle.bg || style.dim !== startStyle.dim)) { try { onStyle(style); } catch { /* saving is best effort */ } }
    if (choice.where === 'screen') {
      // Must run inside the click (user gesture).
      const fs = document.documentElement.requestFullscreen?.({ navigationUI: 'hide' });
      dlg.close();
      active = new Session(deck, slides, { where: 'screen', mode: choice.mode, sessionId, style, onStyle, onKeepLyrics, onPickSong });
      active.unlockAudio();
      fs?.catch?.(() => {});
    } else {
      // Open synchronously in the click, then move it to the other screen.
      const win = window.open(audienceUrl(sessionId), `ainos-audience-${sessionId}`, POPUP_FEATURES);
      if (!win) {
        error.textContent = t('prPopupBlocked');
        error.hidden = false;
        return;
      }
      dlg.close();
      const session = new Session(deck, slides, { where: 'presenter', mode: choice.mode, win, sessionId, style, onStyle, onKeepLyrics, onPickSong });
      active = session;
      session.unlockAudio();
      placeWindow(win).then((placed) => session.setPlaced(placed));
    }
  });
  document.body.append(dlg);
  dlg.showModal();
  startBtn.focus();
}

function newSessionId() {
  try { if (crypto.randomUUID) return crypto.randomUUID(); } catch { /* fall through */ }
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

const audienceUrl = (sessionId) => `/present.html#${encodeURIComponent(sessionId)}`;
const stageUrl = (sessionId) => `/present.html?view=stage#${encodeURIComponent(sessionId)}`;

/** Move the audience window to another screen with the Window Management API, if allowed. */
async function placeWindow(win) {
  if (!('getScreenDetails' in window)) return false;
  try {
    const details = await window.getScreenDetails();
    const other = details.screens.find((s) => s !== details.currentScreen);
    if (!other || win.closed) return false;
    win.moveTo(other.availLeft, other.availTop);
    win.resizeTo(other.availWidth, other.availHeight);
    return true;
  } catch {
    return false;
  }
}

class Session {
  constructor(deck, slides, { where, mode, win = null, sessionId, style = DEFAULT_STYLE, onStyle = null, onKeepLyrics = null, onPickSong = null }) {
    this.deckTitle = str(deck.title);
    this.items = [...deck.items]; // lyrics added live are appended (slides can sit anywhere)
    this.onKeepLyrics = onKeepLyrics;
    this.onPickSong = onPickSong;
    this.liveCount = 0;
    this.lyricsOpen = false;
    this.slides = [...slides, { id: 'end', itemIndex: -1, kind: 'end', title: t('prEndOfPresentation'), lines: [] }];
    this.where = where;
    this.mode = mode;
    this.win = win;
    this.sessionId = sessionId;
    this.placed = false;
    this.style = cleanStyle(style);
    this.onStyle = onStyle;
    this.black = false; // B: the audience sees black until B again or the next slide
    this.index = 0;
    this.alive = true;
    this.cleanups = [];
    this.fsEntered = false;
    this.fsLost = false;
    this.countdown = null; // { endsAt, label } while a countdown shows instead of the slides
    this.cdTimer = 0;
    this.startedAt = Date.now();
    this.prevFocus = document.activeElement;
    this.computeGroups();
    // Automatic mode state.
    this.autoSet = new Set(mode === 'auto' ? this.items.map((it, i) => (isAutoItem(it) ? i : -1)).filter((i) => i >= 0) : []);
    this.failed = new Set();
    this.audio = mode === 'auto' ? new Audio() : null;
    // The visible box a tap-synced video plays in (empty and hidden between videos).
    this.ytBox = mode === 'auto' && this.items.some((it) => isAutoItem(it) && it.source.type === 'youtube')
      ? h('div', { class: 'pr-yt', hidden: true, onclick: (e) => e.stopPropagation() }) : null;
    this.yt = null; // { ctrl, playing } while a video item is loaded
    this.lastPoll = 0;
    this.loadedItem = -1;
    this.loadToken = 0;
    this.loading = false;
    this.userPaused = false;
    this.lastNow = 0;
    this.raf = 0;
    this.lastUiUpdate = 0;

    this.channel = 'BroadcastChannel' in window ? new BroadcastChannel(`ainos-present-${sessionId}`) : null;
    if (where === 'screen') this.buildScreen(); else this.buildPresenter();
    document.body.append(this.root);
    this.listen();
    this.go(0, { user: true });
  }

  /** [first, last] slide index of the item each slide belongs to. */
  computeGroups() {
    this.group = [];
    for (let i = 0; i < this.slides.length;) {
      let j = i;
      const ii = this.slides[i].itemIndex;
      while (ii >= 0 && j + 1 < this.slides.length && this.slides[j + 1].itemIndex === ii) j++;
      for (let k = i; k <= j; k++) this.group[k] = [i, j];
      i = j + 1;
    }
  }

  /** Called inside the Start click so later play() calls are allowed without another gesture. */
  unlockAudio() {
    if (!this.audio) return;
    try {
      const p = this.audio.play();
      p?.catch?.(() => {});
      this.audio.pause();
    } catch { /* no source yet: fine */ }
  }

  // ---- building ----
  buildScreen() {
    this.stage = h('div', { class: 'stage pr-screen-stage' });
    this.hint = h('div', { class: 'pr-hint' });
    const stop = (fn) => (e) => { e.stopPropagation(); fn(); };
    this.playBtn = this.mode === 'auto'
      ? h('button', { type: 'button', class: 'pr-ctrl-btn', 'aria-label': t('prPlayPause'), title: t('prPlayPause'), onclick: stop(() => this.togglePlay()) }, icon('pause'))
      : null;
    this.ctrls = h('div', { class: 'pr-screen-ctrls' },
      this.playBtn,
      h('button', { type: 'button', class: 'pr-ctrl-btn', 'aria-label': t('prEnd'), title: t('prEnd'), onclick: stop(() => this.end()) }, icon('close')));
    this.root = h('div', {
      class: 'pr-overlay pr-screen',
      tabindex: '-1',
      onclick: () => this.next(),
      oncontextmenu: (e) => { e.preventDefault(); this.prev(); },
      onmousemove: () => this.showHint(),
    }, this.stage, this.hint, this.ctrls, this.ytBox);
  }

  buildPresenter() {
    const btn = (ic, label, fn, cls = 'pr-nav-btn') => h('button', { class: cls, type: 'button', 'aria-label': label, title: label, onclick: fn }, icon(ic));
    this.stage = h('div', { class: 'stage pr-current', onclick: () => this.next() });
    this.nextStage = h('div', { class: 'stage pr-next', onclick: () => this.next() });
    this.counter = h('span', { class: 'pr-counter' });
    this.clock = h('span', { class: 'pr-clock' });
    this.elapsed = h('span', { class: 'pr-elapsed' });
    this.audStatus = h('span', { class: 'pr-aud-status' });
    this.reopenBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', hidden: true, onclick: () => this.reopen() }, t('prReopen'));
    this.blackBadge = h('span', { class: 'pr-badge pr-black-badge', hidden: true }, t('prBlackScreen'));
    this.blackBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-pressed': 'false', title: t('prBlackHint'), onclick: () => this.toggleBlack() }, t('prBlackScreen'));
    const lyricsBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: t('prLyricsHint'), onclick: () => this.addLyrics() }, icon('plus'), t('prAddLyrics'));
    const songBtn = this.onPickSong ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: t('prSongHint'), onclick: () => this.addSong() }, icon('plus'), t('prAddSong')) : null;
    // The background, changed live from a pop-over.
    this.bgPop = h('div', { class: 'pr-bg-pop', hidden: true, role: 'dialog', 'aria-label': t('prBackground') },
      bgPicker(this.style, (style) => this.setStyle(style)).el);
    this.bgBtn = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', 'aria-expanded': 'false', onclick: () => this.showBgPop(this.bgPop.hidden) }, t('prBackground'));
    this.helpBtn = h('button', { class: 'btn btn-ghost btn-sm pr-help-btn', type: 'button', 'aria-expanded': 'false', 'aria-label': t('prKeysTitle'), title: t('prKeysTitle'), onclick: () => this.showKeys() }, '?');
    // A countdown before the service, from a pop-over too.
    this.cdStop = h('button', { class: 'btn btn-sm pr-end-btn', type: 'button', hidden: true, onclick: () => { this.stopCountdown(); this.showCdPop(false); } }, t('prCountdownStop'));
    this.cdPop = h('div', { class: 'pr-bg-pop pr-cd-pop', hidden: true, role: 'dialog', 'aria-label': t('prCountdown') },
      h('div', { class: 'pr-label' }, t('prCountdownStart')),
      h('p', { class: 'pr-cd-note' }, t('prCountdownNote', { label: t('prCountdownLabel') })),
      h('div', { class: 'pr-cd-mins' }, COUNTDOWN_MINUTES.map((m) => h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onclick: () => { this.startCountdown(m); this.showCdPop(false); } }, t('prCountdownMin', { n: m })))),
      this.cdStop);
    this.cdBtn = h('button', { class: 'btn btn-ghost btn-sm pr-cd-btn', type: 'button', 'aria-expanded': 'false', title: t('prCountdownHint'), onclick: () => this.showCdPop(this.cdPop.hidden) }, icon('clock'), t('prCountdown'));
    this.autoText = h('span', { class: 'pr-auto-text' });
    this.playBtn = this.mode === 'auto' ? btn('play', t('prPlayPause'), () => this.togglePlay(), 'pr-play-btn') : null;
    this.strip = h('div', { class: 'pr-strip', role: 'list' });
    this.buildThumbs();
    this.root = h('div', { class: 'pr-overlay pr-presenter', tabindex: '-1', role: 'region', 'aria-label': t('prPresenterView') },
      h('header', { class: 'pr-top' },
        h('strong', { class: 'pr-top-title' }, t('prPresenterView')),
        this.deckTitle ? h('span', { class: 'pr-deck-title' }, this.deckTitle) : null,
        h('span', { class: `pr-badge${this.mode === 'auto' ? ' pr-badge-auto' : ''}` }, this.mode === 'auto' ? t('prAutoBadge') : t('prManualBadge')),
        this.audStatus, this.reopenBtn, this.blackBadge,
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', title: t('prStageHint'), onclick: () => this.openStage() }, t('prStageDisplay')),
        h('span', { class: 'pr-spacer' }),
        songBtn, lyricsBtn, this.cdBtn, this.bgBtn, this.blackBtn, this.helpBtn,
        h('span', { class: 'pr-time' }, icon('clock'), this.clock),
        h('span', { class: 'pr-time' }, h('span', { class: 'pr-dim' }, `${t('prElapsed')} `), this.elapsed),
        h('button', { class: 'btn btn-sm pr-end-btn', type: 'button', onclick: () => this.end() }, icon('close'), t('prEnd'))),
      h('div', { class: 'pr-main' },
        h('section', { class: 'pr-cur-wrap' }, h('div', { class: 'pr-label' }, t('prCurrent')), h('div', { class: 'pr-cur-box' }, this.stage)),
        h('aside', { class: 'pr-side' },
          h('div', { class: 'pr-label' }, t('prNext')), this.nextStage,
          h('div', { class: 'pr-nav' },
            btn('chevron-left', t('prPrev'), () => this.prev()),
            this.counter,
            btn('chevron-right', t('prNext'), () => this.next())),
          this.mode === 'auto' ? h('div', { class: 'pr-auto' }, this.playBtn, this.autoText) : null,
          this.ytBox)),
      this.strip,
      this.bgPop, this.cdPop);
    // Thumbnails need layout to fit: render them once the overlay is in the document.
    requestAnimationFrame(() => { if (this.alive) this.renderThumbs(); });
  }

  buildThumbs() {
    clear(this.strip);
    this.thumbs = this.slides.map((s, i) => {
      const st = h('div', { class: 'stage pr-thumb-stage' });
      const b = h('button', {
        class: `pr-thumb${this.group[i][0] === i && i > 0 ? ' pr-thumb-item' : ''}`,
        type: 'button', role: 'listitem', 'aria-label': t('prSlideOf', { n: i + 1, m: this.slides.length }),
        onclick: () => this.go(i, { user: true }),
      }, st, h('span', { class: 'pr-thumb-no' }, String(i + 1)));
      this.strip.append(b);
      return { b, st };
    });
  }

  renderThumbs() {
    this.thumbs.forEach(({ st }, i) => renderSlide(st, this.slides[i], { style: this.style, thumb: true }));
  }

  /** A new background, live: this screen or the presenter's, and the audience window. */
  setStyle(style) {
    this.style = cleanStyle(style);
    rememberStyle(this.style);
    if (!this.alive) return;
    this.render();
    if (this.thumbs) this.renderThumbs();
    this.post({ type: 'style', style: this.style });
    if (this.onStyle) { try { this.onStyle(this.style); } catch { /* best effort */ } }
  }

  showBgPop(open) {
    this.bgPop.hidden = !open;
    this.bgBtn.setAttribute('aria-expanded', String(open));
    if (open && this.cdPop) this.showCdPop(false);
  }

  showCdPop(open) {
    if (!this.cdPop) return;
    this.cdPop.hidden = !open;
    this.cdBtn.setAttribute('aria-expanded', String(open));
    if (open) this.showBgPop(false);
  }

  /** ?: the keys a presentation answers to, in a panel over it (Esc or ? again closes it). */
  showKeys(open = !this.keysEl || this.keysEl.hidden) {
    if (!this.keysEl) {
      const rows = KEY_ROWS.filter(([, , only]) => !only || this.mode === only || (only === 'song' && this.onPickSong));
      this.keysEl = h('div', { class: 'pr-keys', role: 'dialog', 'aria-label': t('prKeysTitle'), hidden: true, onclick: (e) => e.stopPropagation() },
        h('div', { class: 'pr-keys-head' }, h('h2', {}, t('prKeysTitle')),
          h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => this.showKeys(false) }, t('prKeysClose'))),
        h('dl', { class: 'pr-keys-list' }, rows.flatMap(([caps, key]) => [
          h('dt', {}, caps.map((c) => h('kbd', {}, c))),
          h('dd', {}, t(key)),
        ])),
        h('p', { class: 'pr-keys-note' }, t('prKeysNote')));
      this.root.append(this.keysEl);
    }
    this.keysEl.hidden = !open;
    this.helpBtn?.setAttribute('aria-expanded', String(open));
  }

  /** C, or the presenter's Countdown: "Service begins in 4:59" over the background, on both screens. */
  startCountdown(minutes) {
    if (!this.alive) return;
    if (this.black) { this.black = false; this.post({ type: 'black', on: false }); }
    this.countdown = newCountdown(minutes, t('prCountdownLabel'));
    clearInterval(this.cdTimer);
    // When it has run out (and shown 0:00 for a moment), the slides come back.
    this.cdTimer = setInterval(() => { if (this.countdown && Date.now() >= this.countdown.endsAt + COUNTDOWN_HOLD_MS) this.stopCountdown(); }, 500);
    this.post({ type: 'countdown', countdown: this.countdown });
    this.render();
  }

  stopCountdown({ quiet = false } = {}) {
    clearInterval(this.cdTimer);
    this.cdTimer = 0;
    if (!this.countdown) return;
    this.countdown = null;
    this.post({ type: 'countdown', countdown: null });
    if (!quiet && this.alive) this.render();
  }

  cdSlide() { return this.countdown ? { kind: 'countdown', ...this.countdown } : null; }

  /**
   * L: add lyrics to the running presentation. On this screen the slides go black while the
   * words are typed (the dialog would otherwise sit over them in front of everyone).
   */
  addLyrics() {
    if (!this.alive || this.lyricsOpen) return;
    this.lyricsOpen = true;
    const blackBefore = this.black;
    if (this.where === 'screen') this.toggleBlack(true);
    const say = (msg, opts) => { if (this.where === 'presenter') toast(msg, opts); };
    const memo = {}; // this dialog's: a retry after a failed keep reuses the song already saved
    addLyricsDialog({
      style: this.style,
      keepLabel: this.onKeepLyrics ? t('prLyricsKeep') : null,
      onAdd: async ({ title, text, where, show, keep }) => {
        if (!this.alive) return true;
        const cur = this.slides[this.index];
        const afterItemIds = where === 'end' || cur.kind === 'end' ? [] : this.itemIdsBefore(this.index);
        // Unique to this presentation: the setlist page keeps ids from one presentation to the next.
        const item = lyricsItem(title, text, `live-${this.sessionId.slice(0, 8)}-${++this.liveCount}`);
        if (!this.fits(item)) throw new Error(t('prLyricsTooMany', { n: MAX_SLIDES })); // before keeping, so a retry makes no second song
        if (keep && this.onKeepLyrics) await this.onKeepLyrics({ title: item.title, text, afterItemIds, liveId: item.id, memo }); // fails → the dialog shows why and stays
        if (!this.alive) return true; // ended while it saved
        const at = this.insertItem(item, where);
        say(keep ? t('prLyricsKept', { title: item.title }) : t('prLyricsAdded', { title: item.title }));
        if (show) this.go(at, { user: true });
        return true;
      },
      onClose: () => this.dialogClosed(blackBefore),
    });
  }

  /** After a dialog over the show (lyrics, a song): the slides back, full screen again, focus back. */
  dialogClosed(blackBefore) {
    this.lyricsOpen = false;
    if (!this.alive) return;
    if (this.where === 'screen' && !blackBefore) this.toggleBlack(false);
    if (this.fsLost) { // back to full screen; closing with a button click allows it, Esc doesn't (the show then stays in the window)
      this.fsLost = false;
      document.documentElement.requestFullscreen?.({ navigationUI: 'hide' })?.catch(() => {});
    }
    this.root.focus({ preventScroll: true });
  }

  /**
   * S: a song or hymn (by number too) from the church's songs and hymnbooks, put after the
   * current item and shown. In this presentation only; the setlist doesn't change.
   */
  addSong() {
    if (!this.alive || this.lyricsOpen || !this.onPickSong) return;
    this.lyricsOpen = true; // a dialog over the show, as with lyrics (Esc leaving full screen doesn't end it)
    const blackBefore = this.black;
    if (this.where === 'screen') this.toggleBlack(true);
    Promise.resolve().then(() => this.onPickSong()).then((picked) => {
      if (!picked || !this.alive) return;
      const item = { ...picked, id: `live-${this.sessionId.slice(0, 8)}-${++this.liveCount}`, source: null, hasTimings: false };
      if (!this.fits(item)) { toast(t('prLyricsTooMany', { n: MAX_SLIDES }), { error: true }); return; }
      const at = this.insertItem(item, 'after');
      if (this.where === 'presenter') toast(t('prSongAdded', { title: str(item.title) }));
      this.go(at, { user: true });
    }).catch((err) => toast(err?.message || String(err), { error: true }))
      .finally(() => this.dialogClosed(blackBefore));
  }

  /** The ids of the items from slide i's item backwards, nearest first, each once. */
  itemIdsBefore(i) {
    const ids = [];
    for (let k = this.group[i][1]; k >= 0; k--) {
      const id = str(this.items[this.slides[k].itemIndex]?.id);
      if (this.slides[k].itemIndex >= 0 && id && !ids.includes(id)) ids.push(id);
    }
    return ids;
  }

  /** Whether an item's slides can go into the deck (it has some, and the deck stays within MAX_SLIDES). */
  fits(item) {
    const n = flattenDeck({ items: [item] }).length;
    return n > 0 && this.slides.length - 1 + n <= MAX_SLIDES;
  }

  /**
   * Put an item's slides into the running deck, after the current item's slides ('after') or
   * before the end slide ('end'); the current slide stays where it is. Returns the index of
   * the item's first slide, or -1 if it has none or the deck would be too long.
   */

  insertItem(item, where = 'after') {
    if (!this.fits(item)) return -1;
    const flat = flattenDeck({ items: [item] });
    const itemIndex = this.items.length;
    this.items.push(item);
    for (const s of flat) s.itemIndex = itemIndex;
    const end = this.slides.length - 1; // the end slide is always last
    const at = where === 'end' || this.slides[this.index].kind === 'end' ? end : this.group[this.index][1] + 1;
    this.slides.splice(at, 0, ...flat);
    if (this.index >= at) this.index += flat.length;
    this.computeGroups();
    if (this.thumbs) { this.buildThumbs(); this.renderThumbs(); }
    this.sendDeck();
    this.render();
    return at;
  }

  /** B: black the audience's screen, or show the slides again. */
  toggleBlack(on = !this.black) {
    if (!this.alive || this.black === on) return;
    this.black = on;
    this.post({ type: 'black', on });
    this.render();
  }

  // ---- events ----
  listen() {
    const onKey = (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e)) return;
      if (this.handleKey(e.key)) { e.preventDefault(); e.stopPropagation(); }
    };
    // Space on a focused button would also click it on keyup: swallow that.
    const onKeyUp = (e) => { if (!typing(e) && (e.key === ' ' || e.key === 'Spacebar')) { e.preventDefault(); e.stopPropagation(); } };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('keyup', onKeyUp, true);
    this.cleanups.push(() => { window.removeEventListener('keydown', onKey, true); window.removeEventListener('keyup', onKeyUp, true); });

    const onUnload = () => { this.post({ type: 'end' }); this.stopAudio(); };
    window.addEventListener('pagehide', onUnload);
    this.cleanups.push(() => window.removeEventListener('pagehide', onUnload));

    if (this.channel) {
      this.channel.onmessage = (e) => {
        const m = e.data || {};
        if (m.type === 'hello') this.sendDeck();
        else if (m.type === 'key' && typeof m.key === 'string') this.handleKey(m.key);
      };
    }

    if (this.where === 'screen') {
      const onFs = () => {
        if (document.fullscreenElement) { this.fsEntered = true; this.fsLost = false; }
        // Esc while typing lyrics leaves full screen (the browser's own key): that isn't "end the show".
        else if (this.fsEntered && this.lyricsOpen) this.fsLost = true;
        else if (this.fsEntered) this.end();
      };
      document.addEventListener('fullscreenchange', onFs);
      this.cleanups.push(() => document.removeEventListener('fullscreenchange', onFs));
    } else {
      const tick = () => {
        this.clock.textContent = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        this.elapsed.textContent = fmtTime(Date.now() - this.startedAt);
        const open = !!this.win && !this.win.closed;
        this.audStatus.textContent = open ? t('prAudienceOpen') : t('prAudienceClosed');
        this.audStatus.classList.toggle('off', !open);
        this.reopenBtn.hidden = open;
      };
      tick();
      const timer = setInterval(tick, 1000);
      this.cleanups.push(() => clearInterval(timer));
    }
    this.root.focus({ preventScroll: true });

    if (this.audio) {
      const a = this.audio;
      const onState = () => this.updateAuto();
      const onEnded = () => this.onEnded();
      const onError = () => {
        if (!this.alive || this.loadedItem < 0 || !a.getAttribute('src')) return;
        this.audioFailed(this.loadedItem);
      };
      a.addEventListener('play', onState);
      a.addEventListener('pause', onState);
      a.addEventListener('ended', onEnded);
      a.addEventListener('error', onError);
      this.cleanups.push(() => {
        a.removeEventListener('play', onState);
        a.removeEventListener('pause', onState);
        a.removeEventListener('ended', onEnded);
        a.removeEventListener('error', onError);
      });
      const frame = () => {
        if (!this.alive) return;
        this.raf = requestAnimationFrame(frame);
        this.onFrame();
      };
      this.raf = requestAnimationFrame(frame);
      this.cleanups.push(() => cancelAnimationFrame(this.raf));
    }
  }

  handleKey(key) {
    if (!this.alive) return false;
    if (NEXT_KEYS.has(key)) this.next();
    else if (PREV_KEYS.has(key)) this.prev();
    else if (key === 'Home') this.go(0, { user: true });
    else if (key === 'End') this.go(this.slides.length - 1, { user: true });
    else if (key === 'Escape' && this.keysEl && !this.keysEl.hidden) this.showKeys(false);
    else if (HELP_KEYS.has(key)) this.showKeys();
    else if (key === 'Escape' && this.bgPop && !this.bgPop.hidden) this.showBgPop(false);
    else if (key === 'Escape' && this.cdPop && !this.cdPop.hidden) this.showCdPop(false);
    else if (key === 'Escape') this.end();
    else if (PAUSE_KEYS.has(key) && this.audio) this.togglePlay();
    else if (BLACK_KEYS.has(key)) this.toggleBlack();
    else if (LYRICS_KEYS.has(key)) this.addLyrics();
    else if (SONG_KEYS.has(key) && this.onPickSong) this.addSong();
    else if (COUNTDOWN_KEYS.has(key)) { if (this.countdown) this.stopCountdown(); else this.startCountdown(COUNTDOWN_KEY_MINUTES); }
    else return false;
    return true;
  }

  post(msg) { try { this.channel?.postMessage(msg); } catch { /* closed */ } }
  sendDeck() {
    const slides = this.slides.map(({ kind, title, label, lines, attribution, sub, roman }) => ({ kind, title, label, lines, attribution, sub, roman }));
    this.post({ type: 'deck', slides, index: this.index, placed: this.placed, style: this.style, black: this.black, countdown: this.countdown });
  }
  setPlaced(placed) { this.placed = placed; if (this.alive) this.sendDeck(); }

  /** The stage display: another window on the same channel, for a monitor facing the band. */
  openStage() {
    const win = window.open(stageUrl(this.sessionId), `ainos-stage-${this.sessionId}`, POPUP_FEATURES);
    if (!win) toast(t('prPopupBlocked'), { error: true });
  }

  reopen() {
    const win = window.open(audienceUrl(this.sessionId), `ainos-audience-${this.sessionId}`, POPUP_FEATURES);
    if (!win) { toast(t('prPopupBlocked'), { error: true }); return; }
    this.win = win;
    this.placed = false;
    placeWindow(win).then((placed) => this.setPlaced(placed));
  }

  // ---- navigation ----
  next() { this.go(this.index + 1, { user: true }); }
  prev() { this.go(this.index - 1, { user: true }); }

  go(i, { user = false, fromAudio = false } = {}) {
    if (!this.alive) return;
    this.index = Math.max(0, Math.min(this.slides.length - 1, i));
    // The new slide first: the audience then never shows the old one between the black
    // screen (or countdown) ending and the move.
    this.post({ type: 'go', index: this.index });
    if (this.countdown && user) this.stopCountdown({ quiet: true }); // under a black screen, if any: nothing shows between
    if (this.black && user) { this.black = false; this.post({ type: 'black', on: false }); }
    this.render();
    if (this.audio && !fromAudio) this.syncAudio(user);
    this.updateAuto();
  }

  render() {
    // On this screen a black screen is black; the presenter still sees the slide, marked.
    // A countdown shows instead of the slides, on both screens; afterwards the current slide is next.
    const shown = this.black && this.where === 'screen' ? null : this.countdown ? this.cdSlide() : this.slides[this.index];
    renderSlide(this.stage, shown, { style: this.style });
    if (this.where === 'screen') { this.showHint(); return; }
    this.stage.classList.toggle('pr-blacked', this.black);
    this.blackBadge.hidden = !this.black;
    this.blackBtn.setAttribute('aria-pressed', String(this.black));
    renderSlide(this.nextStage, (this.countdown ? this.slides[this.index] : this.slides[this.index + 1]) || null, { style: this.style, thumb: true });
    this.cdBtn.setAttribute('aria-pressed', String(!!this.countdown));
    this.cdStop.hidden = !this.countdown;
    this.counter.textContent = `${this.index + 1} / ${this.slides.length}`;
    this.thumbs.forEach(({ b }, i) => {
      b.classList.toggle('current', i === this.index);
      if (i === this.index) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current');
    });
    this.thumbs[this.index].b.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' });
  }

  showHint() {
    if (!this.hint) return;
    const parts = [`${this.index + 1} / ${this.slides.length}`];
    if (this.mode === 'auto') parts.push(t('prAutoBadge'), t('prPauseHint'));
    parts.push(this.black ? t('prBlackScreenOn') : t('prBlackHint'));
    if (this.countdown) parts.push(t('prCountdownStopHint'));
    parts.push(t('prKeysHint'), t('prEscToExit'));
    this.hint.textContent = parts.join(' · ');
    this.root.classList.add('show-ui');
    clearTimeout(this.hintTimer);
    this.hintTimer = setTimeout(() => this.root.classList.remove('show-ui'), 2200);
  }

  // ---- automatic mode ----
  isAuto(itemIndex) { return this.autoSet.has(itemIndex) && !this.failed.has(itemIndex); }

  // The loaded item's media: its <audio>, or the video's player.
  mediaPaused() { return this.yt ? !this.yt.playing : this.audio.paused; }
  mediaNow() { return this.yt ? this.yt.ctrl.currentMs() : this.audio.currentTime * 1000; }
  mediaDuration() {
    if (this.yt) return this.yt.ctrl.durationMs();
    return Number.isFinite(this.audio.duration) ? this.audio.duration * 1000 : 0;
  }

  syncAudio(user) {
    const s = this.slides[this.index];
    if (!this.isAuto(s.itemIndex)) { this.pauseAudio(); return; }
    const at = num(s.startMs);
    if (this.loadedItem !== s.itemIndex) { this.loadItem(s.itemIndex, at ?? 0); return; }
    if (this.loading) return;
    if (user && at !== undefined) this.seekTo(at);
    if (this.mediaPaused() && !this.userPaused) this.playAudio();
  }

  async loadItem(itemIndex, atMs) {
    const a = this.audio;
    const token = ++this.loadToken;
    this.pauseAudio();
    this.loadedItem = itemIndex;
    this.loading = true;
    this.userPaused = false;
    this.updateAuto();
    const item = this.items[itemIndex];
    if (item.source.type === 'youtube') { this.loadVideo(itemIndex, item, atMs); return; }
    this.stopVideo();
    try {
      const m = await api.get(`/api/tracks/${encodeURIComponent(item.source.trackId)}/manifest`);
      if (token !== this.loadToken || !this.alive) return;
      const url = m?.file?.url;
      // Same-origin signed media URL only (CSP media-src 'self').
      if (typeof url !== 'string' || !url.startsWith('/') || url.startsWith('//')) throw new Error('no media url');
      const gain = Number(m?.normalization?.gain_db);
      a.volume = Number.isFinite(gain) ? Math.min(1, Math.max(0.05, 10 ** (gain / 20))) : 1;
      a.src = url;
      if (atMs > 300) {
        await new Promise((resolve) => {
          const done = () => { a.removeEventListener('loadedmetadata', done); resolve(); };
          a.addEventListener('loadedmetadata', done);
          setTimeout(done, 5000);
        });
        if (token !== this.loadToken || !this.alive) return;
        a.currentTime = atMs / 1000;
      }
      this.lastNow = atMs;
      this.loading = false;
      this.playAudio();
    } catch {
      if (token !== this.loadToken || !this.alive) return;
      this.audioFailed(itemIndex);
    } finally {
      if (token === this.loadToken) { this.loading = false; this.updateAuto(); }
    }
  }

  /** A video item: YouTube's player in the visible box, started at atMs; 'loading' until the player is ready. */
  loadVideo(itemIndex, item, atMs) {
    this.stopAudioOnly();
    this.stopVideo();
    try { window.ainos?.player?.pause?.(); } catch { /* the app's own player */ }
    const host = h('div');
    clear(this.ytBox).append(host);
    this.ytBox.hidden = false;
    const y = { playing: false, ctrl: null };
    this.yt = y;
    y.ctrl = mountYouTube(host, {
      videoId: item.source.videoId, title: str(item.title),
      onProblem: () => { if (this.yt === y && this.alive) this.audioFailed(itemIndex); },
      // Ready (it has taken the seek), even if paused meanwhile: Play and slide changes work from here.
      onReady: () => { if (this.yt === y && this.alive) { this.loading = false; this.updateAuto(); } },
      onState: (state) => {
        if (this.yt !== y || !this.alive) return;
        if (state === YT_STATE.PLAYING) { y.playing = true; this.loading = false; }
        else if (state === YT_STATE.PAUSED || state === YT_STATE.ENDED) y.playing = false;
        if (state === YT_STATE.ENDED) this.onEnded();
        this.updateAuto();
      },
    });
    if (atMs > 300) y.ctrl.seekTo(atMs);
    if (this.userPaused) y.ctrl.pause();
    this.lastNow = atMs;
  }

  stopVideo() {
    if (this.yt) { this.yt.ctrl.destroy(); this.yt = null; }
    if (this.ytBox) { clear(this.ytBox); this.ytBox.hidden = true; }
  }

  audioFailed(itemIndex) {
    if (this.failed.has(itemIndex)) return;
    this.failed.add(itemIndex);
    if (this.loadedItem === itemIndex) { this.loadedItem = -1; this.stopAudio(); }
    toast(t('prAudioFailed', { title: str(this.items[itemIndex]?.title) }), { error: true });
    this.updateAuto();
  }

  playAudio() {
    const a = this.audio;
    if (this.yt && this.alive) {
      try { window.ainos?.player?.pause?.(); } catch { /* the app's own player */ }
      this.yt.ctrl.play();
      return;
    }
    if (!a || !this.alive || !a.getAttribute('src')) return;
    try { window.ainos?.player?.pause?.(); } catch { /* the app's own player */ }
    this.lastNow = a.currentTime * 1000;
    const p = a.play();
    p?.catch?.((err) => {
      if (!this.alive) return;
      if (err?.name === 'NotAllowedError') { this.userPaused = true; this.updateAuto(); }
    });
  }

  pauseAudio() {
    if (this.yt) { this.yt.ctrl.pause(); this.yt.playing = false; return; }
    if (this.audio && !this.audio.paused) this.audio.pause();
  }

  stopAudio() {
    this.stopVideo();
    this.stopAudioOnly();
  }

  stopAudioOnly() {
    const a = this.audio;
    if (!a) return;
    try {
      a.pause();
      a.removeAttribute('src');
      a.load();
    } catch { /* ignore */ }
  }

  seekTo(ms) {
    if (this.yt) { this.yt.ctrl.seekTo(ms); this.lastNow = ms; return; }
    const a = this.audio;
    if (!a.getAttribute('src')) return;
    try { a.currentTime = ms / 1000; } catch { /* not seekable yet */ }
    this.lastNow = ms;
  }

  togglePlay() {
    const a = this.audio;
    if (!a) return;
    const s = this.slides[this.index];
    if (!this.isAuto(s.itemIndex)) return;
    if (this.loadedItem !== s.itemIndex) { this.loadItem(s.itemIndex, num(s.startMs) ?? 0); return; }
    if (this.loading) return;
    if (this.mediaPaused()) { this.userPaused = false; this.playAudio(); } else { this.userPaused = true; this.pauseAudio(); }
  }

  /** Advance when playback crosses a slide's startMs (a cue, so manual jumps never bounce back). */
  onFrame() {
    const a = this.audio;
    if (this.loadedItem < 0 || this.mediaPaused() || (!this.yt && a.seeking) || this.loading) return;
    if (this.yt) {
      if (performance.now() - this.lastPoll < YT_POLL_MS) return;
      this.lastPoll = performance.now();
    }
    const now = this.mediaNow();
    const prev = this.lastNow;
    this.lastNow = now;
    const s = this.slides[this.index];
    if (s.itemIndex === this.loadedItem && now > prev) {
      const [first, last] = this.group[this.index];
      let target = -1;
      for (let k = first; k <= last; k++) {
        const ms = this.slides[k].startMs;
        if (ms !== undefined && ms > prev && ms <= now) target = k;
      }
      if (target >= 0 && target !== this.index) this.go(target, { fromAudio: true });
    }
    if (performance.now() - this.lastUiUpdate > 250) this.updateAuto();
  }

  onEnded() {
    if (!this.alive || this.loadedItem < 0) return;
    const s = this.slides[this.index];
    if (s.itemIndex !== this.loadedItem) return;
    const [, last] = this.group[this.index];
    this.go(last + 1);
  }

  updateAuto() {
    if (!this.audio) return;
    this.lastUiUpdate = performance.now();
    const s = this.slides[this.index];
    const auto = this.isAuto(s.itemIndex);
    const playing = auto && this.loadedItem === s.itemIndex && !this.mediaPaused();
    if (this.playBtn) {
      clear(this.playBtn).append(icon(playing ? 'pause' : 'play'));
      this.playBtn.hidden = !auto;
    }
    if (!this.autoText) return;
    let text;
    if (s.kind === 'end') text = t('prEndOfPresentation');
    else if (auto && this.loading) text = `${s.title} · ${t('prLoading')}`;
    else if (auto) {
      const cur = this.loadedItem === s.itemIndex ? this.mediaNow() : 0;
      const dur = this.loadedItem === s.itemIndex ? this.mediaDuration() : 0;
      text = `${s.title} · ${fmtTime(cur)} / ${fmtTime(dur)}${!playing && this.loadedItem === s.itemIndex ? ` · ${t('prPaused')}` : ''}`;
    } else if (s.kind === 'song' || s.kind === 'title') text = t('prAutoNoAudio');
    else text = t('prAutoWaiting');
    if (this.autoText.textContent !== text) this.autoText.textContent = text;
  }

  // ---- end ----
  end() {
    if (!this.alive) return;
    this.alive = false;
    for (const fn of this.cleanups) { try { fn(); } catch { /* ignore */ } }
    clearTimeout(this.hintTimer);
    clearInterval(this.cdTimer);
    this.stopAudio();
    this.post({ type: 'end' });
    const ch = this.channel;
    setTimeout(() => { try { ch?.close(); } catch { /* ignore */ } }, 300);
    if (this.win && !this.win.closed) { try { this.win.close(); } catch { /* ignore */ } }
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.root.remove();
    if (active === this) active = null;
    try { this.prevFocus?.focus?.({ preventScroll: true }); } catch { /* ignore */ }
  }
}
