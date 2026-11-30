// Present one song without a setlist (spec 6.2): a button on a song's page, a
// hymn's page and a church's song page, for people whose role in a church may
// run slides. The slides are that church's: its words, its order, its hymnal's
// credit. The server checks the role again.
import { h, icon, clear, safely } from './ui.js';
import { api } from './api.js';
import { t } from './i18n.js';
import { myChurches } from './tapsync.js';
import { rememberedChurch, enc, orgUrl } from './church-ui.js';
import { openPresentDialog } from './present/present.js';

const PRESENT_ROLES = ['admin', 'leader', 'operator'];

/** Fetch one song's slides for a church and open the Present dialog. `pick`: { arrangement, source, script }, all optional. */
export async function presentSong(orgId, songId, pick = {}) {
  const query = Object.entries(pick).filter(([, v]) => v).map(([k, v]) => `${k}=${enc(v)}`).join('&');
  const { item } = await api.get(orgUrl(orgId, `/songs/${enc(songId)}/slides${query ? `?${query}` : ''}`));
  openPresentDialog({ title: '', items: [item] });
}

/**
 * A Present button in `host`, once the user turns out to run slides in a
 * church: the one they used last, when they run several. `orgIds`: only these
 * churches know the song (a church's own song). `pick()` is read at the click.
 */
export function presentButton({ songId, orgIds = null, pick = () => ({}) }, host) {
  myChurches().then((all) => {
    const churches = all.filter((o) => PRESENT_ROLES.includes(o.role) && (!orgIds || orgIds.includes(o.id)));
    const church = churches.find((o) => o.id === rememberedChurch()) || churches[0];
    if (!church) return;
    clear(host).append(h('button', { type: 'button', class: 'btn btn-ghost btn-sm', title: t('prSongFor', { name: church.name }), onclick: safely(() => presentSong(church.id, songId, pick())) },
      icon('computer'), t('chPresent')));
  }).catch(() => { /* no button */ });
}
