// The order of service for the band and the AV team (owner's overnight run, 2026-12-10):
// copied as plain text into a chat, or printed. Titles, writers and the chosen arrangement;
// never a song's words. Pure (no DOM), so Node tests reach it.
import { t } from './i18n.js';

/** The rows: [{ n, kind, title, detail }], blank slides left out (they're for the screen). */
export function orderRows(setlist) {
  const rows = [];
  for (const it of Array.isArray(setlist?.items) ? setlist.items : []) {
    if (!it || it.kind === 'blank') continue;
    const n = rows.length + 1;
    if (it.kind === 'song') {
      const arr = Array.isArray(it.arrangements) ? it.arrangements.find((a) => a.id === it.arrangement_id) : null;
      const detail = [it.artist, arr?.name].map((x) => String(x ?? '').trim()).filter(Boolean).join(' · ');
      rows.push({ n, kind: 'song', title: it.missing || !it.title ? t('ooMissingSong') : String(it.title), detail });
    } else if (it.kind === 'scripture') {
      rows.push({ n, kind: 'scripture', title: String(it.title || it.usfm_ref || ''), detail: t('chKindScripture') });
    } else if (it.kind === 'text') {
      rows.push({ n, kind: 'text', title: String(it.title || ''), detail: '' });
    }
  }
  return rows;
}

/** The order of service as text: the setlist's name and date, the church, then one line an item. */
export function orderText(setlist, { church = '', date = '' } = {}) {
  const rows = orderRows(setlist);
  const lines = [[setlist?.name, date].map((x) => String(x ?? '').trim()).filter(Boolean).join(' · ')];
  if (String(church).trim()) lines.push(String(church).trim());
  lines.push('');
  for (const r of rows) lines.push(`${r.n}. ${r.title}${r.detail ? ` (${r.detail})` : ''}`);
  if (!rows.length) lines.push(t('ooEmpty'));
  return `${lines.join('\n').trim()}\n`;
}
