// What a catalog admin (ADMIN_USER_IDS on the server) does in the app: give a
// song its YouTube video, take a wrong video out, set a song's Scripture, and
// add a song by its video. Every route checks the admin list again; these
// controls only show for people on it (`is_admin` on /api/me).
import { h, icon, toast, formDialog, safely } from './ui.js';
import { api } from './api.js';
import { t, SONG_LANGUAGES, getSongLang } from './i18n.js';
import { parseSongReferences } from './bible-ref.js';

const STATUS_TEXT = { added: 'caAdded', exists: 'caExists', moved: 'caMoved', restored: 'caRestored' };

const linkField = () => ({ name: 'url', label: t('caLink'), placeholder: 'https://youtu.be/…', max: 500, required: true, help: t('caLinkHelp') });

/** Ask for a YouTube link and make it a source of this song. Resolves true once it is. */
export async function addVideo(song) {
  const r = await formDialog({
    title: t('caAddVideo'), intro: t('caAddVideoFor', { title: song.title }), fields: [linkField()], submitLabel: t('caAdd'),
    onSubmit: (v) => api.post('/api/admin/youtube/import', { url: v.url, song_id: song.id }),
  });
  if (r) toast(t(STATUS_TEXT[r.status] || 'caAdded'));
  return Boolean(r);
}

/** Add a song to the catalog by its YouTube video; its title and artist come from the video. */
export async function addSongFromVideo() {
  const r = await formDialog({
    title: t('caAddSong'), intro: t('caAddSongDesc'), submitLabel: t('caAdd'),
    fields: [linkField(), { name: 'language', label: t('caLanguage'), type: 'select', value: getSongLang(), options: SONG_LANGUAGES.map((l) => [l.code, l.native]) }],
    onSubmit: (v) => api.post('/api/admin/youtube/import', v),
  });
  if (!r) return;
  toast(t(STATUS_TEXT[r.status] || 'caAdded'));
  location.hash = `#/song/${encodeURIComponent(r.song.id)}`;
}

async function hideVideo(video) {
  const r = await formDialog({
    title: t('caHide'), intro: t('caHideAsk', { title: video.title }), submitLabel: t('caHide'), danger: true,
    onSubmit: () => api.del(`/api/admin/youtube/${encodeURIComponent(video.videoId)}`),
  });
  if (r) toast(t('caHidden'));
  return Boolean(r);
}

async function editScripture(song) {
  const { groups } = await api.get(`/api/songs/${encodeURIComponent(song.id)}/scripture`);
  const lines = groups.flatMap((g) => g.references.map((r) => `${g.section_label ? `${g.section_label}: ` : ''}${r.reference}`));
  const saved = await formDialog({
    title: t('caScripture'), intro: t('caScriptureDesc', { title: song.title }), wide: true,
    fields: [{ name: 'references', label: t('scriptureCard'), type: 'textarea', rows: 6, max: 1000, value: lines.join('\n'), placeholder: 'Psalm 23\nV2: Romans 12:1-2' }],
    onSubmit: (v) => {
      const { references, bad } = parseSongReferences(v.references);
      if (bad.length) throw new Error(t('caBadReference', { line: bad[0] }));
      return api.put(`/api/songs/${encodeURIComponent(song.id)}/scripture`, { references });
    },
  });
  if (saved) toast(t('caScriptureSaved'));
  return Boolean(saved);
}

const button = (label, onClick, cls = 'btn-ghost') => h('button', { type: 'button', class: `btn ${cls} btn-sm`, onclick: safely(onClick) }, label);

/** The admin's card on a song's page; null for everyone else. `videos`: its YouTube sources; `onChange` runs after a change. */
export function catalogAdminCard(app, { song, videos = [], onChange }) {
  if (!app.me?.is_admin) return null;
  const act = (fn) => async () => { if (await fn()) onChange(); };
  return h('section', { class: 'rp-card catalog-admin' }, h('h3', {}, t('caTitle')),
    h('p', { class: 'muted small' }, t('caDesc')),
    videos.length ? h('ul', { class: 'catalog-admin-list' }, videos.map(({ youtube: y }) => h('li', {},
      h('span', { class: 'catalog-admin-name' }, y.title, h('span', { class: 'dim small' }, y.channelTitle)),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-label': `${t('caHide')}: ${y.title}`, onclick: safely(act(() => hideVideo(y))) }, t('caHide'))))) : null,
    h('div', { class: 'catalog-admin-actions' },
      button([icon('plus'), t('caAddVideo')], act(() => addVideo(song))),
      button(t('caScripture'), act(() => editScripture(song)))));
}

/** The admin's row in Settings: add a song by its video; nothing for everyone else. */
export function catalogAdminRows(app) {
  return app.me?.is_admin ? [{ title: t('caAddSong'), desc: t('caAddSongDesc'), control: button(t('caAdd'), addSongFromVideo) }] : [];
}
