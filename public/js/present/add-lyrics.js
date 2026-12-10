// Lyrics straight into a presentation (owner's request, 2026-12-10): paste or type the
// words and they become slides at once, right after the current item or at the end, in
// this browser only. Split exactly as the server splits a song (lyricsItem in slides.js). Someone who may edit the church's songs and setlist can also keep them:
// saved as one of the church's songs and put in the setlist (the caller's keep()).
import { h, icon } from '../ui.js';
import { t, sectionName } from '../i18n.js';
import { lyricsItem, lyricsTitle, LYRICS_MAX_CHARS, TITLE_MAX } from '../slides.js';
import { renderSlide } from './stage.js';

export { lyricsItem };

/**
 * The dialog. heading: its title; place: offer "after the current item / at the end"; keepLabel: offer to keep
 * the words (null: not allowed); style: the presentation's background, for the preview.
 * onAdd({ title, text, where, show, keep }) may be async; the dialog closes once it resolves
 * to anything but false. onClose() runs when it closes, either way.
 */
export function addLyricsDialog({ heading = null, place = true, keepLabel = null, style = null, submitLabel = null, onAdd, onClose = () => {} }) {
  const titleId = `pr-lyr-${Math.random().toString(36).slice(2, 8)}`;
  const title = h('input', { type: 'text', maxlength: String(TITLE_MAX), placeholder: t('chSongTitlePh'), 'aria-label': t('prLyricsSongTitle') });
  const text = h('textarea', { class: 'pr-lyrics-text', rows: '12', spellcheck: 'false', maxlength: String(LYRICS_MAX_CHARS), placeholder: t('chLyricsPh'), 'aria-label': t('prLyricsWords') });
  const preview = h('div', { class: 'stage pr-lyrics-preview', 'aria-hidden': 'true' });
  const summary = h('p', { class: 'pr-summary', 'aria-live': 'polite' });
  const where = { value: 'after' };
  const whereBtns = place ? ['after', 'end'].map((v) => h('button', { type: 'button', 'aria-pressed': String(v === where.value), onclick: () => {
    where.value = v;
    for (const b of whereBtns) b.setAttribute('aria-pressed', String(b.dataset.v === v));
  }, 'data-v': v }, t(v === 'after' ? 'prLyricsAfter' : 'prLyricsEnd'))) : [];
  const keep = keepLabel ? h('input', { type: 'checkbox' }) : null;
  const error = h('p', { class: 'pr-error', role: 'alert', hidden: true });
  const addBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: true }, icon('plus'), submitLabel || t('prLyricsAdd'));
  const showBtn = place ? h('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: true }, icon('play'), t('prLyricsAddShow')) : null;
  const cancelBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm' }, t('cancel'));

  let busy = false;
  const update = () => {
    const item = lyricsItem(title.value, text.value, 'preview');
    const n = item.slides.length;
    summary.textContent = !n ? t('chPasteEmpty')
      : [n === 1 ? t('prLyricsCount1') : t('prLyricsCount', { n }), [...new Set(item.slides.map((s) => sectionName(s.label)))].join(' · ')].join(' · ');
    const first = item.slides[0];
    renderSlide(preview, first ? { kind: 'song', lines: first.lines, label: sectionName(first.label) } : null, { style, thumb: true });
    for (const b of [addBtn, showBtn]) if (b) b.disabled = busy || !n;
  };
  title.addEventListener('input', update);
  text.addEventListener('input', update);

  const dlg = h('dialog', { class: 'pr-dlg pr-lyrics-dlg', 'aria-labelledby': titleId },
    h('h2', { id: titleId }, heading || t('prAddLyricsTitle')),
    h('p', { class: 'pr-lyrics-intro' }, t('prAddLyricsIntro')),
    h('div', { class: 'pr-lyrics' },
      h('div', { class: 'pr-lyrics-left' },
        h('label', { class: 'field' }, h('span', {}, t('prLyricsSongTitle')), title),
        h('label', { class: 'field' }, h('span', {}, t('prLyricsWords')), text),
        h('p', { class: 'pr-lyrics-help' }, t('chHelp1'), ' ', t('chHelp2'))),
      h('div', { class: 'pr-lyrics-right' },
        h('div', { class: 'pr-label' }, t('prLyricsPreview')), preview, summary,
        place ? h('div', { class: 'pr-lyrics-where' }, h('div', { class: 'pr-label' }, t('prLyricsWhere')), h('div', { class: 'bg-seg', role: 'group' }, whereBtns)) : null,
        keep ? h('label', { class: 'pr-lyrics-keep' }, keep, h('span', {}, keepLabel)) : null)),
    error,
    h('div', { class: 'dialog-actions' }, cancelBtn, addBtn, showBtn));

  const submit = async (show) => {
    if (busy) return;
    busy = true;
    error.hidden = true;
    update();
    try {
      const ok = await onAdd({ title: lyricsTitle(title.value, text.value), text: text.value, where: where.value, show, keep: !!keep?.checked });
      if (ok !== false) dlg.close();
    } catch (err) {
      error.textContent = err?.message || String(err);
      error.hidden = false;
    } finally {
      busy = false;
      if (dlg.open) update();
    }
  };
  addBtn.addEventListener('click', () => submit(false));
  showBtn?.addEventListener('click', () => submit(true));
  cancelBtn.addEventListener('click', () => dlg.close());
  dlg.addEventListener('close', () => { dlg.remove(); onClose(); });
  // Keys typed here are words: the app's own shortcuts don't see them (a running presentation
  // also skips keys aimed at a dialog, see Session.listen in present.js).
  dlg.addEventListener('keydown', (e) => e.stopPropagation());
  document.body.append(dlg);
  dlg.showModal();
  update();
  text.focus();
  return dlg;
}
